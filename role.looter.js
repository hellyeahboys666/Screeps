'use strict';
// Carries a dead stronghold's loot home: the core's ruin, its containers once their
// ramparts are gone, and tombstones. Memory: {role: 'looter', home, target}.
// Source Keepers share stronghold rooms, so paths keep 4 tiles away from them.
// Trips between rooms follow a room route that skips rooms other players own
// (room.intel): a looter once walked through a neighbour's 6-tower RCL8 room.

var roomIntel = require('room.intel');

var KEEPER_RANGE = 4;
var ROUTE_TTL = 300;

function keeperCostCallback(roomName, matrix)
{
    var room = Game.rooms[roomName];
    if (!room) return matrix;
    var keepers = room.find(FIND_HOSTILE_CREEPS, {
        filter: function(c) { return c.owner && c.owner.username == 'Source Keeper'; }
    });
    for (var k of keepers)
    {
        for (var dy = -KEEPER_RANGE; dy <= KEEPER_RANGE; dy++) for (var dx = -KEEPER_RANGE; dx <= KEEPER_RANGE; dx++)
        {
            var x = k.pos.x + dx, y = k.pos.y + dy;
            if (x >= 0 && x <= 49 && y >= 0 && y <= 49) matrix.set(x, y, 0xff);
        }
    }
    return matrix;
}

function travel(creep, pos, range)
{
    return creep.moveTo(pos, {range: range, reusePath: 10, maxOps: 4000, costCallback: keeperCostCallback});
}

function isHighway(roomName)
{
    var m = /^[WE](\d+)[NS](\d+)$/.exec(roomName);
    return !!m && (Number(m[1]) % 10 == 0 || Number(m[2]) % 10 == 0);
}

// Room list from here to `dest`, skipping foreign-owned rooms (dest itself allowed).
// Cached in memory; replanned when the creep leaves the route or it gets old.
function routeTo(creep, dest)
{
    var here = creep.room.name;
    var cached = creep.memory._route;
    if (cached && cached.dest == dest && Game.time - cached.t < ROUTE_TTL)
    {
        var i = cached.rooms.indexOf(here);
        if (i >= 0) return cached.rooms.slice(i + 1);
    }
    var route = Game.map.findRoute(here, dest, {routeCallback: function(roomName) {
        if (roomName != dest && roomIntel.isForeignOwned(roomName)) return Infinity;
        return isHighway(roomName) ? 1 : 1.5;
    }});
    if (!Array.isArray(route))
    {
        delete creep.memory._route;
        return null;
    }
    var rooms = [here].concat(route.map(function(step) { return step.room; }));
    creep.memory._route = {dest: dest, t: Game.time, rooms: rooms};
    return rooms.slice(1);
}

// Walk room by room along the safe route, each leg kept to two rooms.
function travelToRoom(creep, dest)
{
    var rest = routeTo(creep, dest);
    if (!rest || rest.length == 0)
    {
        travel(creep, new RoomPosition(25, 25, dest), 20);
        return;
    }
    var result = creep.moveTo(new RoomPosition(25, 25, rest[0]), {range: 23, reusePath: 10, maxRooms: 2,
        maxOps: 4000, costCallback: keeperCostCallback});
    if (result == ERR_NO_PATH) travel(creep, new RoomPosition(25, 25, dest), 20);
}

function storeTotal(store)
{
    return store && typeof store.getUsedCapacity == 'function' ? store.getUsedCapacity() || 0 : 0;
}

function underHostileRampart(object)
{
    return object.pos.lookFor(LOOK_STRUCTURES).some(function(s) {
        return s.structureType == STRUCTURE_RAMPART && !s.my && !s.isPublic;
    });
}

function findLoot(creep)
{
    var room = creep.room;
    var candidates = [];
    if (typeof FIND_RUINS != 'undefined') candidates = candidates.concat(room.find(FIND_RUINS));
    candidates = candidates.concat(room.find(FIND_TOMBSTONES));
    candidates = candidates.concat(room.find(FIND_STRUCTURES, {
        filter: function(s) { return s.structureType == STRUCTURE_CONTAINER; }
    }));
    candidates = candidates.filter(function(o) { return storeTotal(o.store) > 0 && !underHostileRampart(o); });
    var dropped = room.find(FIND_DROPPED_RESOURCES, {filter: function(r) { return r.amount >= 50; }});
    return creep.pos.findClosestByRange(candidates.concat(dropped));
}

function deliver(creep)
{
    var home = Game.rooms[creep.memory.home];
    if (creep.room.name != creep.memory.home || !home)
    {
        travelToRoom(creep, creep.memory.home);
        return;
    }
    var sink = home.terminal && home.terminal.store.getFreeCapacity() > 0 ? home.terminal : home.storage;
    if (!sink)
    {
        return;
    }
    for (var type in creep.store)
    {
        if (creep.store[type] > 0)
        {
            if (creep.transfer(sink, type) == ERR_NOT_IN_RANGE) travel(creep, sink.pos, 1);
            return;
        }
    }
}

function retire(creep)
{
    var spawn = creep.room.name == creep.memory.home
        ? creep.pos.findClosestByRange(FIND_MY_SPAWNS) : undefined;
    if (!spawn)
    {
        travelToRoom(creep, creep.memory.home);
        return;
    }
    if (spawn.recycleCreep(creep) == ERR_NOT_IN_RANGE) travel(creep, spawn.pos, 1);
}

module.exports = {
    run: function(creep)
    {
        if (creep.spawning) return;
        roomIntel.record(creep.room);
        var carried = storeTotal(creep.store);
        // Leave with enough life to walk home (about 60 ticks per room, plus margin).
        var returnTicks = creep.memory.returnTicks || 200;
        if (carried > 0 && (creep.store.getFreeCapacity() == 0 || creep.ticksToLive < returnTicks))
        {
            creep.memory.returning = true;
        }
        if (creep.memory.returning)
        {
            if (carried == 0)
            {
                creep.memory.returning = false;
                if (creep.memory.done || creep.ticksToLive < 2 * returnTicks) { creep.memory.done = true; retire(creep); return; }
            }
            else
            {
                deliver(creep);
                return;
            }
        }
        if (creep.memory.done) { retire(creep); return; }
        if (creep.room.name != creep.memory.target)
        {
            travelToRoom(creep, creep.memory.target);
            return;
        }
        var loot = findLoot(creep);
        if (!loot)
        {
            creep.memory.done = true;
            if (carried > 0) creep.memory.returning = true;
            return;
        }
        var result;
        if (loot.store)
        {
            var type = Object.keys(loot.store).filter(function(k) { return loot.store[k] > 0; })[0];
            result = creep.withdraw(loot, type);
        }
        else
        {
            result = creep.pickup(loot);
        }
        if (result == ERR_NOT_IN_RANGE) travel(creep, loot.pos, 1);
    }
};

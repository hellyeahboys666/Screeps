'use strict';
// Rooms other players own. Their towers shoot our civilians, so long trips (looters)
// route around them. Recorded whenever we have vision of a room: our creeps passing
// through, observers, our own rooms' neighbours. Only foreign-owned rooms are stored,
// so Memory.roomIntel stays small.
//   Memory.roomIntel[roomName] = {owner, level, seen}

var SCAN_INTERVAL = 20;
var FORGET_TICKS = 50000;

function intel()
{
    return Memory.roomIntel || (Memory.roomIntel = {});
}

function foreignOwner(room)
{
    var c = room && room.controller;
    return c && c.owner && !c.my ? c.owner.username : undefined;
}

function record(room)
{
    if (!room) return;
    var owner = foreignOwner(room);
    if (owner)
    {
        intel()[room.name] = {owner: owner, level: room.controller.level, seen: Game.time};
    }
    else if (Memory.roomIntel && Memory.roomIntel[room.name])
    {
        delete Memory.roomIntel[room.name];
    }
}

// Every SCAN_INTERVAL ticks: record every visible room and forget stale entries.
function scan()
{
    if (Game.time % SCAN_INTERVAL != 0) return;
    for (var name in Game.rooms) record(Game.rooms[name]);
    var map = Memory.roomIntel;
    if (!map) return;
    for (var roomName in map)
    {
        if (!map[roomName] || Game.time - (map[roomName].seen || 0) > FORGET_TICKS) delete map[roomName];
    }
}

function isForeignOwned(roomName)
{
    var room = Game.rooms[roomName];
    if (room) return !!foreignOwner(room);
    var entry = Memory.roomIntel && Memory.roomIntel[roomName];
    return !!(entry && Game.time - (entry.seen || 0) <= FORGET_TICKS);
}

module.exports = {record: record, scan: scan, isForeignOwned: isForeignOwned,
    SCAN_INTERVAL: SCAN_INTERVAL, FORGET_TICKS: FORGET_TICKS};

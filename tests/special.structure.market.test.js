// Power purchasing: immediate deals under a market-tracking max price, the credit
// floor, terminal-energy limits, the standing bid and the faster recheck.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');

function makeStore(contents, free, capacity) {
    return {
        getUsedCapacity(resource) { return contents[resource] || 0; },
        getFreeCapacity(resource) { return resource === undefined ? free.total : (free[resource] || 0); },
        getCapacity(resource) { return capacity[resource]; }
    };
}

function setup(options = {}) {
    const calls = {deals: [], orders: [], reprices: [], cancels: []};
    const sells = options.sells || [];
    const buys = options.buys || [];
    const myOrders = options.myOrders || {};
    const game = {
        time: 1000,
        market: {
            credits: options.credits === undefined ? 700e6 : options.credits,
            orders: myOrders,
            getAllOrders(filter) {
                return (filter.type === 'sell' ? sells : buys).filter(o => o.resourceType === filter.resourceType)
                    .concat(Object.values(myOrders).filter(o => o.type === filter.type && o.resourceType === filter.resourceType));
            },
            getHistory() { return options.history || []; },
            calcTransactionCost(amount) { return Math.ceil(amount * (options.energyPerUnit || 0.5)); },
            deal(id, amount, room) { calls.deals.push({id, amount, room}); return 0; },
            createOrder(order) { calls.orders.push(order); return 0; },
            changeOrderPrice(id, price) { calls.reprices.push({id, price}); return 0; },
            cancelOrder(id) { calls.cancels.push(id); return 0; },
            extendOrder() { return 0; }
        }
    };
    const memory = Object.assign({}, options.memory || {});
    const powerSpawn = {
        id: 'ps1', structureType: 'powerSpawn',
        store: makeStore({power: 0, energy: 5000}, {power: 100, energy: 0}, {power: 100, energy: 5000})
    };
    const room = {
        name: 'E9S18',
        memory: {},
        controller: {my: true, level: 8},
        storage: {store: makeStore({}, {}, {})},
        terminal: {store: makeStore({energy: options.terminalEnergy === undefined ? 50000 : options.terminalEnergy},
            {total: options.terminalFree === undefined ? 200000 : options.terminalFree}, {})},
        find() { return [powerSpawn]; }
    };
    const spawn = {name: 'Spawn1', room, memory: {nextMarketCheck: 2009}};
    const source = fs.readFileSync(path.join(root, 'market.specialStructures.js'), 'utf8');
    const sandbox = {
        module: {exports: {}}, exports: {},
        require: (name) => (name === 'market.exposure' ? {getPending: () => 0, addPending: () => {}} : undefined),
        Game: game, Memory: memory,
        _: {some(c, p) { return c.some(p); }},
        FIND_MY_STRUCTURES: 1, STRUCTURE_POWER_SPAWN: 'powerSpawn', STRUCTURE_NUKER: 'nuker',
        RESOURCE_POWER: 'power', RESOURCE_GHODIUM: 'ghodium', RESOURCE_ENERGY: 'energy',
        ORDER_SELL: 'sell', ORDER_BUY: 'buy', OK: 0
    };
    vm.runInNewContext(source, sandbox, {filename: 'market.specialStructures.js'});
    return {market: sandbox.module.exports, spawn, calls, game};
}

const HISTORY = [{avgPrice: 2700, volume: 500000}, {avgPrice: 2700, volume: 500000}];
const SELLS = [
    {id: 's1', resourceType: 'power', price: 2714.711, remainingAmount: 369, roomName: 'E1S1'},
    {id: 's2', resourceType: 'power', price: 2770.493, remainingAmount: 978, roomName: 'E2S2'},
    {id: 's3', resourceType: 'power', price: 3079.381, remainingAmount: 500, roomName: 'E3S3'}
];
const BUYS = [{id: 'b1', resourceType: 'power', price: 2637.984, remainingAmount: 94, roomName: 'E4S4'}];
const LIVE_MEMORY = {
    specialStructureBuyPrices: {power: 3500},
    specialStructureCreditFloor: {power: 400e6},
    specialStructureMaxOpenExposure: {power: 30e6}
};
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok ' + name); }

test('deals the sell orders under the market-tracking max price, cheapest first', () => {
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory: LIVE_MEMORY});
    const status = market.maintain(spawn);
    const power = status.resources.power;
    assert.strictEqual(power.maxPrice, 2835); // 2700 * 1.05, under the 3500 hard cap
    assert.deepStrictEqual(calls.deals.map(d => [d.id, d.amount]), [['s1', 369], ['s2', 978]]);
    assert.strictEqual(power.dealt, 1347);
});

test('bids just above the best competing buyer for the rest', () => {
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory: LIVE_MEMORY});
    market.maintain(spawn);
    assert.strictEqual(calls.orders.length, 1);
    assert.strictEqual(calls.orders[0].type, 'buy');
    assert.strictEqual(calls.orders[0].price, 2637.994);
    assert.strictEqual(calls.orders[0].totalAmount, 10000 - 1347);
});

test('paid deals do not count toward the open-order exposure limit', () => {
    // 15M open-order limit: ~24.4M of deals are already paid, and the 1000-unit bid
    // for the rest (~2.6M) still fits the limit.
    const big = [{id: 's9', resourceType: 'power', price: 2714, remainingAmount: 9000, roomName: 'E5S5'}];
    const memory = Object.assign({}, LIVE_MEMORY, {specialStructureMaxOpenExposure: {power: 15e6}});
    const {market, spawn, calls} = setup({sells: big, buys: BUYS, history: HISTORY, memory});
    const status = market.maintain(spawn);
    assert.strictEqual(status.resources.power.dealt, 9000);
    assert.strictEqual(calls.orders.length, 1, JSON.stringify(status.resources.power));
    assert.strictEqual(calls.orders[0].totalAmount, 1000);
});

test('rechecks soon while the stockpile is still filling', () => {
    const {market, spawn} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory: LIVE_MEMORY});
    market.maintain(spawn);
    assert.strictEqual(spawn.memory.nextMarketCheck, 1100);
});

test('the hard cap still wins over the market average', () => {
    const memory = Object.assign({}, LIVE_MEMORY, {specialStructureBuyPrices: {power: 2300}});
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory});
    const status = market.maintain(spawn);
    assert.strictEqual(status.resources.power.maxPrice, 2300);
    assert.strictEqual(calls.deals.length, 0);
    assert(calls.orders.every(o => o.price <= 2300));
});

test('stops dealing at the credit floor', () => {
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory: LIVE_MEMORY,
        credits: 400e6 + 369 * 2714.711 + 10});
    const status = market.maintain(spawn);
    assert.deepStrictEqual(calls.deals.map(d => d.id), ['s1']);
    assert.strictEqual(status.resources.power.dealStop, 'credit reserve');
    assert.strictEqual(calls.orders.length, 0, 'no new bid beyond the floor either');
});

test('limits a deal to the energy in the terminal', () => {
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: HISTORY, memory: LIVE_MEMORY,
        terminalEnergy: 100, energyPerUnit: 0.5});
    const status = market.maintain(spawn);
    assert.deepStrictEqual(calls.deals.map(d => [d.id, d.amount]), [['s1', 199]]);
    assert.strictEqual(status.resources.power.dealStop, 'terminalEnergy');
});

test('without market history, falls back to the hard cap', () => {
    const {market, spawn, calls} = setup({sells: SELLS, buys: BUYS, history: [], memory: LIVE_MEMORY});
    const status = market.maintain(spawn);
    assert.strictEqual(status.resources.power.maxPrice, 3500);
    assert.strictEqual(calls.deals.length, 3);
});
console.log('PASS: ' + passed + ' special-structure market tests');

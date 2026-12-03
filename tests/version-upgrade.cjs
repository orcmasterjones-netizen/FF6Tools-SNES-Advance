// node tests/version-upgrade.cjs Regular-v1.6.5.sfc Regular-v1.8.sfc [editor-0.7-export.smc]
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const [old, current, project] = process.argv.slice(2).map(file => fs.readFileSync(file));
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const same = (a, b) => assert.equal(hash(a), hash(b));
assert.equal(hash(old), "55299ab791580ab09ffabb105f8d4b6f35b068873f74f299a0eb492e0fb76059");
assert.equal(hash(current), "d27e1c7be88dd779ce4fbda284b80e9294fb43a96abd0b2574cc97fd7c70b150");
const context = vm.createContext({console, atob, crypto: crypto.webcrypto});
for (const [, file] of fs.readFileSync(path.join(root, "index.html"), "utf8").matchAll(/<script defer src="([^"]+)"/g)) {
    if (file === "ui.js") break;
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {filename:file});
}
const open = vm.runInContext("data => openEditorFile(Uint8Array.from(data)).then(result => result.session)", context);
function checksum(bytes) {
    bytes.writeUInt32LE(0xffff, 0xffdc);
    const sum = bytes.reduce((total, value) => total + value, 0) & 0xffff;
    bytes.writeUInt16LE(sum ^ 0xffff, 0xffdc);
    bytes.writeUInt16LE(sum, 0xffde);
}
// Independent oracle: transplant every difference between the two external
// releases onto the old output and compare the complete exported file.
function migrated(input) {
    const expected = Buffer.from(input);
    const payload = expected.subarray(expected.length - current.length);
    for (let i = 0; i < old.length; i++) {
        if (old[i] === current[i] || (i >= 0xffdc && i < 0xffe0)) continue;
        assert.equal(payload[i], old[i], 'overlapping fixture edit at ' + i.toString(16));
        payload[i] = current[i];
    }
    checksum(payload);
    return expected;
}
(async () => {
    for (const input of [old, Buffer.concat([Buffer.alloc(512, 73), old]), ...(project ? [project] : [])]) {
        const prior = hash(input), expected = migrated(input);
        const session = await open(input);
        assert.equal(session.upgraded, true);
        same(session.export(), expected);
        assert.equal(hash(input), prior);
        const fresh = await open(expected);
        assert.equal(fresh.upgraded, false);
        same(fresh.export(), expected);
        if (input === project) assert.ok(fresh.project?.state.rooms.length, 'expected an authored room');
    }
    const custom = Buffer.from(current);
    custom[0x300456] ^= 1;
    same((await open(custom)).export(), custom);
    // Legacy dialogue, a partial hook, occupied new code, or a modified
    // dormant Kefka script cannot silently be overwritten by an upgrade.
    for (const [at, error] of [[0x300456,/Tzen dialogue/],[0x203a4,/Valor/],
                               [0x28770,/inventory/],[0x39377a,/Kefka script/]]) {
        const copy = Buffer.from(old);
        copy[at] ^= 1;
        const before = hash(copy);
        await assert.rejects(open(copy), error);
        assert.equal(hash(copy), before);
    }
    const session = await open(current);
    const assets = vm.runInContext("sessionAssets", context)(session);
    for (const id of [0x16f, 0x174]) {
        const script = assets.packed("scripts", id);
        assets.set("scripts", id, Uint8Array.from([0xfd, ...script]));
    }
    const output = Buffer.from(session.export());
    for (const [start, end] of [[0x2303e,0x23041],[0x2fb80,0x2fbb1],[0x393779,0x393785],[0x3937fe,0x393832]])
        same(output.subarray(start, end), current.subarray(start, end));
    const reopened = vm.runInContext("sessionAssets", context)(await open(output));
    for (const id of [0x16f, 0x174]) same(reopened.packed("scripts", id), assets.packed("scripts", id));
    console.log("PASS: exact legacy upgrade, copier header, reopen, conflict handling, Tzen text and Kefka/bonus AI isolation.");
})().catch(error => {console.error(error);process.exitCode = 1;});

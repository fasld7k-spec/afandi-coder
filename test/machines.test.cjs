'use strict';
/** Test machines (src/shared/machines.ts, src/shared/machineScripts.ts) and where they reach projects
 *  (shared/projects.ts machine, shared/projectBrief.ts briefContextBlock). */

const test = require('node:test');
const assert = require('node:assert/strict');
const mc = require('./load-ts.cjs')('src/shared/machines.ts');
const scripts = require('./load-ts.cjs')('src/shared/machineScripts.ts');
const pj = require('./load-ts.cjs')('src/shared/projects.ts');
const pb = require('./load-ts.cjs')('src/shared/projectBrief.ts');

const now = '2026-12-09T10:00:00.000Z';

test('This PC is always first, made when the file has none, and cannot be removed', () => {
  const list = mc.parseMachines(null, 'windows', now);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'local');
  assert.equal(list[0].kind, 'local');
  assert.equal(list[0].os, 'windows');
  const withSrv = mc.parseMachines({ machines: [{ id: 'srv', name: 'srv', host: 'srv', os: 'windows' }, { id: 'local', name: 'Mine', folders: ['I:\\work'] }] }, 'windows', now);
  assert.deepEqual(withSrv.map((m) => m.id), ['local', 'srv']);
  assert.equal(withSrv[0].name, 'Mine');
  assert.deepEqual(withSrv[0].folders, ['I:\\work']);
  assert.ok('error' in mc.removeMachine(withSrv, 'local'));
  assert.deepEqual(mc.removeMachine(withSrv, 'srv').list.map((m) => m.id), ['local']);
});

test('parseMachines drops bad rows: no host, a host that looks like an option, duplicate ids', () => {
  const list = mc.parseMachines({ machines: [
    { id: 'a', host: '' },
    { id: 'b', host: '-oProxyCommand=calc' },
    { id: 'c', host: 'srv extra' },
    { id: 'd', host: 'user@192.168.1.50', port: 2222 },
    { id: 'd', host: 'other' },
    { id: 'Bad Id', host: 'x' },
  ] }, 'windows', now);
  assert.deepEqual(list.map((m) => m.id), ['local', 'd']);
  assert.equal(list[1].port, 2222);
  assert.equal(list[1].autoRefresh, true);
});

test('upsertMachine: a new machine gets an id from its name, needs a host, keeps This PC local', () => {
  const base = mc.parseMachines(null, 'windows', now);
  assert.ok('error' in mc.upsertMachine(base, { name: 'x', host: '' }, 'windows', now));
  const a = mc.upsertMachine(base, { name: 'Test Server', host: 'srv', port: '22', os: 'windows', folders: 'E:\\work\\wt\nC:\\\nC:\\Windows\\Temp', cleanFolders: ['C:\\work\\tmp'] }, 'windows', now);
  assert.equal(a.machine.id, 'test-server');
  assert.equal(a.machine.port, 22);
  assert.deepEqual(a.machine.folders, ['E:\\work\\wt'], 'a drive root and the Windows folder are refused');
  assert.deepEqual(a.machine.cleanFolders, ['C:\\work\\tmp']);
  const b = mc.upsertMachine(a.list, { id: 'local', name: '', host: 'ignored', os: 'linux', notes: ' GPU box ' }, 'windows', now);
  assert.equal(b.machine.kind, 'local');
  assert.equal(b.machine.os, 'windows');
  assert.equal(b.machine.host, undefined);
  assert.equal(b.machine.name, 'This PC');
  assert.equal(b.machine.notes, 'GPU box');
  const c = mc.upsertMachine(b.list, { id: 'test-server', name: 'srv', host: 'srv', autoRefresh: false }, 'windows', now);
  assert.equal(c.machine.autoRefresh, false);
  assert.deepEqual(c.machine.folders, ['E:\\work\\wt'], 'a save that does not name the folders keeps them');
  assert.ok('error' in mc.upsertMachine(c.list, { id: 'nope', host: 'x' }, 'windows', now));
});

test('isSafeFolder refuses roots, system folders, whole profiles, wildcards and ..', () => {
  for (const p of ['C:\\', 'C:', 'E:/', 'C:\\Windows', 'c:\\windows\\temp', 'C:\\Program Files\\x', 'C:\\ProgramData', 'C:\\Users', 'C:\\Users\\bob', 'E:\\work\\*', 'E:\\a\\..\\b', 'relative\\x', '%TEMP%\\x', '\\\\server\\share\\x']) {
    assert.equal(mc.isSafeFolder(p, 'windows'), false, p);
  }
  for (const p of ['E:\\work\\wt', 'C:\\work\\tmp', 'C:\\Users\\bob\\AppData\\Local\\Temp', 'R:\\data', 'E:/cache/npm']) {
    assert.equal(mc.isSafeFolder(p, 'windows'), true, p);
  }
  for (const p of ['/', '/etc', '/usr/lib', '/var', '/home/bob', '/tmp/../etc']) assert.equal(mc.isSafeFolder(p, 'linux'), false, p);
  for (const p of ['/srv/work', '/home/bob/build', '/var/tmp/ci', '/tmp/x']) assert.equal(mc.isSafeFolder(p, 'linux'), true, p);
});

test('sshConfigHosts lists plain aliases only', () => {
  const cfg = 'Host srv\n  HostName 192.168.1.50\nHost prod dock\nHost *\n  User x\nhost !bad "quoted"\nMatch all\n';
  assert.deepEqual(mc.sshConfigHosts(cfg), ['srv', 'prod', 'dock', 'quoted']);
});

test('ssh and scp arguments: BatchMode always, the host after --, a port when set', () => {
  const a = mc.sshArgs({ host: 'srv' }, 'mkdir .afandi');
  assert.ok(a.includes('BatchMode=yes'));
  assert.deepEqual(a.slice(-3), ['--', 'srv', 'mkdir .afandi']);
  const b = mc.sshArgs({ host: 'u@h', port: 2222 }, 'x');
  assert.deepEqual(b.slice(b.indexOf('-p'), b.indexOf('-p') + 2), ['-p', '2222']);
  const c = mc.scpArgs({ host: 'srv', port: 2222 }, 'C:\\t\\a.ps1', '.afandi/a.ps1');
  assert.ok(c.includes('-P'));
  assert.equal(c[c.length - 1], 'srv:.afandi/a.ps1');
  assert.throws(() => mc.sshArgs({ host: '-oProxyCommand=x' }, 'x'));
});

test('encodeArg is base64 JSON with no character a shell would read', () => {
  const s = mc.encodeArg({ command: 'Write-Output "a & b" | Out-Null; $x = \'é\'' });
  assert.match(s, /^[A-Za-z0-9+/=]+$/);
  assert.deepEqual(JSON.parse(Buffer.from(s, 'base64').toString('utf8')).command, 'Write-Output "a & b" | Out-Null; $x = \'é\'');
  assert.equal(Buffer.from(mc.encodeActionArg('linux', 'custom', { command: 'df -h' }), 'base64').toString('utf8'), 'df -h');
});

test('parseSnapshot reads a PowerShell probe, one-item arrays included, and marks fake GPUs', () => {
  const raw = {
    ok: true, os: 'windows', osName: 'Microsoft Windows Server 2022 Standard', host: 'WIN-TEST01', user: 'WIN-TEST01\\builder',
    cpu: { model: 'Intel(R) Xeon(R) CPU E5-2697 v4 @ 2.30GHz', sockets: 1, cores: 18, threads: 36, load: 7 },
    mem: { total: 103079215104, free: 80000000000 },
    disks: { name: 'C:', label: '', total: 500, free: 100 },
    gpus: [{ name: 'Matrox G200eR2', vram: 16777216 }, { name: 'NVIDIA GeForce RTX 4090', vram: 4293918720 }],
    top: { name: 'node', pid: 42, mem: 1000 },
    users: 'Administrator',
    uptime: 3600.4,
  };
  const s = mc.parseSnapshot(raw, 5);
  assert.equal(s.online, true);
  assert.equal(s.cpu.threads, 36);
  assert.equal(s.disks.length, 1);
  assert.equal(s.disks[0].label, undefined);
  assert.deepEqual(s.gpus.map((g) => g.real), [false, true]);
  assert.equal(s.top[0].pid, 42);
  assert.deepEqual(s.users, ['Administrator']);
  assert.equal(s.uptimeSec, 3600);
  const off = mc.parseSnapshot({ ok: false, error: 'Permission denied (publickey)' }, 5);
  assert.equal(off.online, false);
  assert.match(off.error, /publickey/);
  assert.equal(mc.parseSnapshot(null, 5).online, false);
  for (const fake of ['Microsoft Basic Display Adapter', 'Microsoft Remote Display Adapter', 'Microsoft Hyper-V Video', 'ASPEED Graphics Family']) {
    assert.equal(mc.isRealGpu(fake), false, fake);
  }
});

test('lastJsonOf takes the last JSON line and skips warnings and a BOM', () => {
  assert.deepEqual(mc.lastJsonOf('\uFEFFWARNING: x\r\n{"ok":true,"a":1}\r\n'), { ok: true, a: 1 });
  assert.equal(mc.lastJsonOf('nothing here'), null);
});

test('actionArgs: folders come from the machine, never from the request; bad requests are refused', () => {
  const m = { os: 'windows', folders: ['E:\\work\\wt', 'C:\\'], cleanFolders: ['C:\\work\\tmp'] };
  const procs = mc.actionArgs(m, 'procs', { folders: ['C:\\Windows'] }, [10]);
  assert.deepEqual(procs.args, { folders: ['E:\\work\\wt'], exclude: [10] });
  assert.ok('error' in mc.actionArgs(m, 'kill', { pids: [] }));
  assert.deepEqual(mc.actionArgs(m, 'kill', { pids: [4, 1234, 1234, 'x', 5.5] }).args.pids, [1234]);
  const dry = mc.actionArgs(m, 'cleanFolders', { folders: ['D:\\'] });
  assert.deepEqual(dry.args, { dryRun: true, hours: 24, folders: ['C:\\work\\tmp'] });
  assert.equal(mc.actionArgs(m, 'cleanTemp', { dryRun: false, hours: 0 }).args.hours, 1);
  assert.ok('error' in mc.actionArgs({ ...m, cleanFolders: [] }, 'cleanFolders', {}));
  assert.ok('error' in mc.actionArgs({ ...m, folders: [] }, 'procs', {}));
  assert.ok('error' in mc.actionArgs(m, 'custom', { command: '   ' }));
  assert.ok('error' in mc.actionArgs(m, 'custom', { command: 'x'.repeat(mc.CUSTOM_COMMAND_MAX + 1) }));
  assert.equal(mc.isMachineAction('rm -rf'), false);
  assert.equal(mc.actionSupported('linux', 'kill'), false);
  assert.equal(mc.actionSupported('linux', 'custom'), true);
  assert.equal(mc.actionTimeoutMs('custom', { timeoutSec: 99999 }), 3600_000);
});

test('the brief line names the machine, how to reach it and its shell; This PC says so', () => {
  const srv = mc.upsertMachine(mc.parseMachines(null, 'windows', now), { name: 'srv', host: 'srv', os: 'windows', notes: 'Tools under E:\\work\\tools' }, 'windows', now).machine;
  const line = mc.machineBriefLine(srv);
  assert.match(line, /on the machine "srv", not on this PC/);
  assert.match(line, /ssh -o BatchMode=yes srv/);
  assert.match(line, /Windows PowerShell 5\.1/);
  assert.match(line, /Tools under E:\\work\\tools/);
  assert.match(mc.machineBriefLine(mc.defaultLocalMachine('windows', now)), /on this PC/);
  assert.equal(mc.machineBriefLine(undefined), '');
  assert.equal(mc.machineTag(srv), 'tests on srv');
});

test('a project keeps its machine; an empty one clears it, a save without it keeps it', () => {
  const a = pj.upsertProject([], { name: 'Acme', members: [], machine: 'srv' }, now);
  assert.equal(a.project.machine, 'srv');
  const b = pj.upsertProject(a.list, { id: a.project.id, name: 'Acme', members: [] }, now);
  assert.equal(b.project.machine, 'srv');
  const c = pj.upsertProject(b.list, { id: a.project.id, name: 'Acme', members: [], machine: '' }, now);
  assert.equal(c.project.machine, undefined);
  assert.equal(pj.parseProjects({ projects: [{ id: 'x', name: 'X', machine: 'Not An Id!' }] })[0].machine, undefined);
  assert.equal(pj.parseProjects({ projects: [{ id: 'x', name: 'X', machine: 'srv' }] })[0].machine, 'srv');
  const line = pj.projectsLine(a.list, () => undefined, (id) => (id === 'srv' ? 'tests on srv' : ''));
  assert.match(line, /\[tests on srv\]/);
});

test('the project brief carries the machine line, even with no brief text yet', () => {
  const block = pb.briefContextBlock({ projectId: 'p', projectName: 'P', brief: '', decisions: '', briefPath: '/b', decisionsPath: '/d', machine: 'Where to run: on srv.' });
  assert.ok(block && block.includes('Where to run: on srv.'));
  assert.equal(pb.briefContextBlock({ projectId: 'p', projectName: 'P', brief: '', decisions: '', briefPath: '/b', decisionsPath: '/d' }), null);
});

test('the scripts hold every mode and the safety checks', () => {
  for (const mode of mc.MACHINE_ACTIONS.concat(['probe'])) assert.ok(scripts.MACHINE_PS1.includes(`'${mode}'`), mode);
  assert.ok(scripts.MACHINE_PS1.includes('ReparsePoint'), 'never follows a link while cleaning');
  assert.ok(scripts.MACHINE_PS1.includes('GetOwner'), 'kill checks the owner');
  assert.ok(scripts.MACHINE_PS1.includes('$allowed -notcontains $id'), 'kill re-reads its own candidates');
  assert.ok(scripts.MACHINE_PS1.includes('inside the user profile'), 'temp clean stays in the profile');
  assert.ok(!scripts.MACHINE_PS1.includes('Remove-Item'), 'no recursive delete');
  assert.match(scripts.MACHINE_SH, /^#!\/bin\/sh/);
  assert.notEqual(scripts.scriptHash('a'), scripts.scriptHash('b'));
});

test('formatBytes and usedPct', () => {
  assert.equal(mc.formatBytes(0), '0 B');
  assert.equal(mc.formatBytes(1536), '1.5 KB');
  assert.equal(mc.formatBytes(96 * 1024 ** 3), '96.0 GB');
  assert.equal(mc.usedPct(100, 25), 75);
  assert.equal(mc.usedPct(0, 0), 0);
});

test('the manager sees the machines he may give a project, only when there is more than This PC', () => {
  const now = '2026-12-09T00:00:00.000Z';
  const local = mc.defaultLocalMachine('windows', now);
  assert.equal(mc.machinesLine([local]), '');
  const r = mc.upsertMachine([local], { name: 'srv', kind: 'ssh', host: 'srv', os: 'windows', folders: [], cleanFolders: [], autoRefresh: false }, 'windows', now);
  assert.equal(mc.machinesLine(r.list), '[MACHINES] local "This PC" (the PC you are on); srv "srv" (ssh srv, windows).');
});

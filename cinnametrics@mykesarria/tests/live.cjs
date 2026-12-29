// Runs the compiled providers against local Linux files. No Cinnamon UI is started.
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const {imports} = require('./bootstrap.cjs');
(async () => {
  const context = { imports, global: {logError: console.error} };
  vm.createContext(context);
  vm.runInContext(await fs.readFile(path.join(__dirname,'../files/cinnametrics@mykesarria/applet.js'),'utf8'), context);
  const reader = {
    async readText(p) { try { return await fs.readFile(p,'utf8'); } catch { return null; } },
    async listFileNames(p) { try { return (await fs.readdir(p)).sort(); } catch { return []; } },
    async readLink(p) { try { return path.resolve(path.dirname(p),await fs.readlink(p)); } catch { return null; } },
    async queryFilesystem(p) { try { const st=await fs.statfs(p); return {totalBytes:Number(st.bsize)*Number(st.blocks), freeBytes:Number(st.bsize)*Number(st.bavail)}; } catch { return null; } },
    monotonicSeconds() { return Number(process.hrtime.bigint()) / 1e9; },
    dispose() {}
  };
  const manager = new context.CinnaMetrics.SensorManager(reader);
  await manager.sample('auto');
  await new Promise(resolve => setTimeout(resolve, 150));
  const result = await manager.sample('auto');
  if (!result.cpu || !Number.isFinite(result.cpu.percent)) throw new Error('Live CPU sample invalid');
  if (!result.memory || result.memory.usedBytes + result.memory.availableBytes !== result.memory.totalBytes) throw new Error('Live RAM accounting invalid');
  if (!result.network) throw new Error('Live network provider failed');
  if (!result.storage?.root || !Number.isFinite(result.storage.root.totalBytes) || result.storage.root.totalBytes <= 0) throw new Error('Live storage capacity invalid');
  if (result.errors.length) throw new Error('Unexpected provider errors: ' + result.errors.join());
  console.log('Live Linux provider smoke: PASS');
  console.log(JSON.stringify({logicalCPUs: result.cpu.cores.length, cpuPercent: Number(result.cpu.percent.toFixed(2)),
    memoryPercent: Number(result.memory.percent.toFixed(2)), networkInterfaces: result.network.interfaces.length,
    selectedInterfaces: result.network.selected, storageTotalBytes: result.storage.root.totalBytes,
    storageDevice: result.storage.root.deviceName, hardwareSensors: result.hardware.sensors.length,
    validHardwareSensors: result.hardware.sensors.filter(x=>x.status==='ok').length,
    note: 'Container hardware; not the user machine or a real Cinnamon UI.'},null,2));
  manager.dispose();
})().catch(error => {console.error(error);process.exitCode = 1;});

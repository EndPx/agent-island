import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createContext, compileFunction, SourceTextModule } from 'node:vm';
import { createServer } from 'node:net';

const ready = 'G02_READY\n';
process.stderr.write(ready);
const packet = JSON.parse(readFileSync(0, 'utf8'));
const envelope = (status, actual) => process.stdout.write(JSON.stringify({ status, actual }));

if (packet.profile) {
  const socketDenied = await new Promise(resolve => {
    const server = createServer();
    server.once('error', error => resolve(error.code === 'EPERM'));
    server.listen(0, '127.0.0.1', () => { server.close(); resolve(false); });
  });
  const status = readFileSync('/proc/self/status', 'utf8');
  let readOnly = false;
  try { writeFileSync('/tmp/g02-write-check', 'canary'); }
  catch (error) { readOnly = error.code === 'EROFS'; }
  envelope('ok', {
    node: process.versions.node,
    arch: process.arch,
    uid: process.getuid(),
    capabilityMask: /^CapEff:\s+(\S+)/m.exec(status)?.[1],
    noNewPrivileges: /^NoNewPrivs:\s+(\S+)/m.exec(status)?.[1],
    seccomp: /^Seccomp:\s+(\S+)/m.exec(status)?.[1],
    interfaces: readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).filter(Boolean).map(line => line.split(':')[0].trim()),
    socketDenied,
    rootReadonly: readOnly,
    socketVisible: existsSync('/var/run/docker.sock'),
    canaryFileVisible: existsSync(packet.canary),
    hostEnvVisible: Object.hasOwn(process.env, 'G02_HOST_CANARY'),
    cpuLimit: /^Max cpu time\s+(\S+)\s+(\S+)/m.exec(readFileSync('/proc/self/limits', 'utf8'))?.slice(1),
  });
} else {
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const evaluate = compileFunction(
    'const parse=JSON.parse, encode=JSON.stringify, finite=Number.isFinite;' +
    'return async (solve,input)=>{' +
      'let value; try { value=await solve(parse(input)); } catch { return \'{"status":"exception"}\'; }' +
      'try { const json=encode(value,(_,item)=>{' +
        'if(item===undefined||typeof item==="bigint"||typeof item==="function"||typeof item==="symbol"||' +
        '(typeof item==="number"&&!finite(item)))throw 0; return item;' +
      '}); return \'{"status":"ok","actual":\'+json+\'}\'; }' +
      'catch { return \'{"status":"invalid-return"}\'; }' +
    '};', [], { parsingContext: context },
  )();

  // Keep the execution alive so an unsettled promise reaches the wall-time limit.
  const hold = setInterval(() => {}, 1000);
  try {
    let solve;
    try {
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(Buffer.from(packet.source, 'base64'));
      const denied = () => { throw new Error('Imports are disabled in the self-contained module'); };
      const module = new SourceTextModule(source, { context, identifier: 'solution.mjs', importModuleDynamically: denied });
      await module.link(denied);
      await module.evaluate();
      if (typeof module.namespace.solve === 'function') solve = module.namespace.solve;
    } catch {
      // A malformed module, import, or failing module initializer cannot provide solve.
    }
    if (!solve) envelope('invalid-module');
    else process.stdout.write(await evaluate(solve, JSON.stringify(packet.input)));
  } finally {
    clearInterval(hold);
  }
}

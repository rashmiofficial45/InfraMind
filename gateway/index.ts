import { readGatewayConfig } from './config.js';
import { createGateway } from './server.js';

const config = readGatewayConfig();
const gateway = createGateway(config);

let shuttingDown = false;
async function stop(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', service: 'inference-gateway', event: 'signal', signal }));
  const idle = await gateway.shutdown();
  process.exit(idle ? 0 : 1);
}

process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));

gateway.server.listen(config.port, config.host, () => {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    service: 'inference-gateway',
    event: 'started',
    host: config.host,
    port: config.port,
    maxConcurrency: config.maxConcurrency,
    interactiveQueueLimit: config.interactiveQueueLimit,
    backgroundQueueLimit: config.backgroundQueueLimit,
    fairnessSkips: config.fairnessSkips,
    authEnabled: Boolean(config.authToken),
  }));
});

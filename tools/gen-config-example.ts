/** Regenerates firmware/echo-node/echo_config.example.h from the platform's own generator (placeholder values only). */
import { writeFileSync } from 'node:fs';
import { generateEchoConfig } from '../packages/shared/src/provisioning.ts';

const header = generateEchoConfig({
  deviceId: '00000000-0000-0000-0000-000000000000',
  deviceName: 'Example node',
  username: 'dev_00000000000000000000',
  password: null,
  topicBase: 'echo/your-workspace/server-room/example-node',
  brokerHost: 'mqtt.example.com',
  brokerPort: 8883,
  tls: true,
  metrics: ['temp', 'humidity', 'motion', 'door']
}).replace('// echo_config.h: generated', '// echo_config.example.h: EXAMPLE ONLY (placeholder values). Real files are generated');
writeFileSync(new URL('../firmware/echo-node/echo_config.example.h', import.meta.url), header);
console.log('wrote firmware/echo-node/echo_config.example.h');

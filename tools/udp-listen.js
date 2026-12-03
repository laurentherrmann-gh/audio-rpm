// Stand-in for SimHub: listens for DiRT Rally 2.0 packets and prints the decoded rpm and gear once a second.
//   npm run listen                 (port 20777)
//   PORT=20778 npm run listen
//   npm run listen -- --relay 192.168.1.50   also forward every packet, unchanged, to SimHub there
//                                            (port 20777; HOST:PORT for another): the PC game's
//                                            own telemetry into SimHub, to see what SimHub makes of it
import { createSocket } from 'node:dgram';
import { parseDr2Packet, GAME_RPM_DIVISOR } from '../src/dr2-packet.js';

const PORT = Number(process.env.PORT || 20777);
const RPM_DIVISOR = Number(process.env.RPM_DIVISOR || GAME_RPM_DIVISOR);
const sock = createSocket('udp4'), argv = process.argv.slice(2);
const relay = argv.includes('--relay') ? argv[argv.indexOf('--relay') + 1] : null;
const [relayHost, relayPort] = relay ? [relay.split(':')[0], Number(relay.split(':')[1] || 20777)] : [];
const out = relay ? createSocket('udp4') : null;
let count = 0, last = null, bytes = 0;

sock.on('message', msg => {
  count++; bytes = msg.length;
  if (out) out.send(msg, relayPort, relayHost);
  try { last = parseDr2Packet(msg, { rpmDivisor: RPM_DIVISOR }); } catch (e) { console.error(e.message); }
});

setInterval(() => {
  if (!count) { console.log('waiting for packets…'); return; }
  const { rpm, maxRpm, idleRpm, gear, maxGears, time } = last;
  console.log(`${count} pkt/s  ${bytes} B  rpm ${rpm.toFixed(0).padStart(5)}  gear ${gear ? gear.toFixed(0) : '—'}  (idle ${idleRpm.toFixed(0)}, max ${maxRpm.toFixed(0)}, ${maxGears} gears)  t=${time.toFixed(1)}s${out ? `  → ${relayHost}:${relayPort}` : ''}`);
  count = 0;
}, 1000);

sock.bind(PORT, () => console.log(`listening for DR2 packets on udp/${PORT}`));

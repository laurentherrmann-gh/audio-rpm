// DiRT Rally 2.0 UDP telemetry packet ("extradata=3"): 66 little-endian float32 = 264 bytes.
//
// Field offsets match open-source DR2 decoders (e.g. the cm-telemetry crate reads speed at
// bytes 28..32, gear at 132..136, rpm at 148..152, track length at 244..248).
// The game sends the three rpm fields as engine speed in radians per second (rpm × π/30), not rpm/10
// as is often said: the cars' own values come out round that way (994.84 is 9,500 rpm, 188.50 is
// 1,800), and the clips' limiters match them to 1% (docs/measurements.md, "The game's own limits").
// Read as rpm/10 they would be 4.7% high. RPM_DIVISOR (packet value = rpm / divisor) overrides it.

/** rpm per unit of the game's rpm fields: they are radians per second. */
export const GAME_RPM_DIVISOR = 30 / Math.PI;

export const DR2_FLOATS = 66;
export const DR2_BYTES = DR2_FLOATS * 4;

export const FIELD = Object.freeze({
  time: 0,          // s, total time
  lapTime: 1,       // s
  lapDistance: 2,   // m
  totalDistance: 3, // m
  speed: 7,         // m/s
  throttle: 29,     // 0..1
  steer: 30,        // −1..1
  brake: 31,        // 0..1
  clutch: 32,       // 0..1
  gear: 33,         // 0 = neutral, -1 (or 10) = reverse
  lap: 36,
  rpm: 37,          // rpm / divisor
  totalLaps: 60,
  trackLength: 61,  // m
  maxRpm: 63,       // rpm / divisor
  idleRpm: 64,      // rpm / divisor
  maxGears: 65,
});

/**
 * @param {{time:number, rpm:number, maxRpm:number, idleRpm:number,
 *          gear?:number, maxGears?:number, speed?:number, throttle?:number}} s
 * @param {{rpmDivisor?:number, exact?:Array<{maxRpm:number, idleRpm:number, gears:number, raw:number[]}>}} [opts]
 *   exact: the cars' own values (src/dr2-game-values.json); when max rpm, idle and gears are one car's,
 *   its float32s go out bit for bit, as the game sends them
 * @returns {Buffer}
 */
export function buildDr2Packet(s, { rpmDivisor = GAME_RPM_DIVISOR, exact = null } = {}) {
  const buf = Buffer.alloc(DR2_BYTES);
  const set = (field, v) => buf.writeFloatLE(Number.isFinite(v) ? v : 0, FIELD[field] * 4);
  set('time', s.time);
  set('lapTime', s.time);
  set('speed', s.speed ?? 0);
  set('throttle', s.throttle ?? 0);
  set('gear', s.gear ?? 0);
  set('lap', 0);
  set('rpm', s.rpm / rpmDivisor);
  set('totalLaps', 1);
  set('trackLength', 10000);
  const own = exact?.find(c => c.maxRpm === Math.round(s.maxRpm) && c.idleRpm === Math.round(s.idleRpm) && c.gears === (s.maxGears ?? 6));
  set('maxRpm', own ? own.raw[0] : s.maxRpm / rpmDivisor);
  set('idleRpm', own ? own.raw[1] : s.idleRpm / rpmDivisor);
  set('maxGears', s.maxGears ?? 6);
  return buf;
}

/** Inverse of buildDr2Packet, for the listener tool and tests. */
export function parseDr2Packet(buf, { rpmDivisor = GAME_RPM_DIVISOR } = {}) {
  if (buf.length < 256) throw new Error(`packet too short: ${buf.length} bytes (expected ${DR2_BYTES})`);
  const get = field => (FIELD[field] * 4 + 4 <= buf.length ? buf.readFloatLE(FIELD[field] * 4) : NaN);
  return {
    time: get('time'),
    speed: get('speed'),
    gear: get('gear'),
    rpm: get('rpm') * rpmDivisor,
    maxRpm: get('maxRpm') * rpmDivisor,
    idleRpm: get('idleRpm') * rpmDivisor,
    maxGears: get('maxGears'),
    throttle: get('throttle'),
    steer: get('steer'),
    brake: get('brake'),
    clutch: get('clutch'),
    distance: get('lapDistance'),
  };
}

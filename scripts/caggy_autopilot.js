// CAGGY BIRD (in OPERATOR) endless autopilot agent -- Frida in-process JavaScript.
//
// Endless mode:
//   * Never stops for a score target, saved best, session duration, or death.
//   * Crashes return through the game's own "FLY AGAIN" handler and play continues.
//   * The only way it ends is when you stop the Python launcher (Ctrl+C) or close the game.
//
// Normal-play guarantee:
//   * The only input sent to the mini-game is CaggyGame.FieldPress(), the same
//     handler used by a left click / tap on the play field.
//   * Score, progress, seed, physics fields and save files are never written.
//   * The only other write is OS.<HasPointer> = true before CaggyGame.Tick.
//     This tells CaggyGame that the mouse is still over the open phone; without
//     it the game auto-pauses when driven without a real moving mouse.
//
// Method RVAs are selected by the on-disk GameAssembly.dll size, which the
// Python launcher passes as __CAGGY_CONFIG.gameAssemblyFileSize. Both profiles
// use Unity 6000.7.1f1 and the same CaggyGame/CaggySim field layout.
//   * OPERATOR 0.10.0.4593 (GameAssembly.dll size 105803776)
//   * OPERATOR 0.10.0.4595 (GameAssembly.dll size 106560512, 2026-12-27 update)
//
// The Python launcher may prepend: const __CAGGY_CONFIG = {...};
const DEFAULTS = {
  margin: 14,             // flap when y is this far below the aiming point.
  aimBias: -2,            // slight downward bias; keeps headroom below ceiling.
  logEverySteps: 120      // telemetry every ~1 second of flight.
};
const CONFIG = Object.assign({}, DEFAULTS, typeof __CAGGY_CONFIG === 'undefined' ? {} : __CAGGY_CONFIG);

const gameModule = Process.getModuleByName('GameAssembly.dll');
const base = gameModule.base;
const PROFILES = [
  { version: '0.10.0.4593', gameAssemblyFileSize: 105803776, tick: 0x0086EB50, stepOnce: 0x0087A960, fieldPress: 0x00865200 },
  { version: '0.10.0.4595', gameAssemblyFileSize: 106560512, tick: 0x00918AF0, stepOnce: 0x00924A00, fieldPress: 0x0090F1A0 }
];
const gameAssemblyFileSize = typeof __CAGGY_CONFIG === 'undefined' ? undefined : __CAGGY_CONFIG.gameAssemblyFileSize;
const profile = PROFILES.find(p => p.gameAssemblyFileSize === gameAssemblyFileSize);
if (!profile) {
  send({ event: 'unsupported-version', gameAssemblyFileSize, gameAssemblyMappedSize: gameModule.size, supported: PROFILES.map(p => ({ version: p.version, gameAssemblyFileSize: p.gameAssemblyFileSize })) });
  throw new Error('Unsupported OPERATOR GameAssembly.dll build; no method-offset profile matches');
}
const ex = {};
for (const e of Module.enumerateExportsSync('GameAssembly.dll')) ex[e.name] = e.address;
const getClass = new NativeFunction(ex['il2cpp_object_get_class'], 'pointer', ['pointer']);
const gm = new NativeFunction(ex['il2cpp_class_get_method_from_name'], 'pointer', ['pointer', 'pointer', 'int']);
function cs(s) { return Memory.allocUtf8String(s); }
const fieldFn = new NativeFunction(base.add(profile.fieldPress), 'void', ['pointer', 'pointer']);

// Field offsets recovered from the IL2CPP metadata of the version above.
const F = {
  gameApp: 0x260, gameSim: 0x270, gameProgress: 0x278,
  gameMode: 0x288, gameClock: 0x2a4, gameTicks: 0x2f0, gameOverGuard: 0x178,
  gameRunSeed: 0x24, gameRunId: 0x20, gameFlapCount: 0x2c,
  appOS: 0x10, osHasPointer: 0x41,
  simPhase: 0x18, simY: 0x1c, simPrevY: 0x20, simVel: 0x24, simScroll: 0x28,
  simSpeed: 0x30, simTime: 0x34, simScore: 0x38, simLevel: 0x3c, simSteps: 0x48,
  simGates: 0x60, simGateCount: 0x68, gateSize: 32,
  progBest: 0x10, progRuns: 0x28
};

let game = null, sim = null, os = null, fieldMi = null;
let lastMode = -1, lastRunId = -1, lastScore = -1, lastLogStep = -1;
let attempts = 0, runStartAt = 0, deathLogged = false;
let inMaintenance = false, lastErrorAt = 0;
const startedAt = Date.now();

function r32(p, off) { return p.add(off).readS32(); }
function rf(p, off) { return p.add(off).readFloat(); }
function ru(p, off) { return p.add(off).readU32(); }

function getProgress() {
  if (!game) return null;
  const p = game.add(F.gameProgress).readPointer();
  if (p.isNull()) return null;
  return { best: r32(p, F.progBest), runs: r32(p, F.progRuns) };
}

function snapshot(s) {
  return {
    mode: r32(game, F.gameMode), clock: rf(game, F.gameClock), runId: r32(game, F.gameRunId),
    seed: '0x' + ru(game, F.gameRunSeed).toString(16), flapCount: r32(game, F.gameFlapCount),
    phase: r32(s, F.simPhase), y: rf(s, F.simY), vy: rf(s, F.simVel),
    scroll: rf(s, F.simScroll), speed: rf(s, F.simSpeed), time: rf(s, F.simTime),
    score: r32(s, F.simScore), level: r32(s, F.simLevel), gateCount: r32(s, F.simGateCount),
    flightSteps: r32(s, F.simSteps)
  };
}

function pressField() {
  if (!fieldMi || game === null) return;
  inMaintenance = true;
  try { fieldFn(game, fieldMi); } finally { inMaintenance = false; }
}

// A repeating logger must not spam on a persistent exception; never halt for it.
function reportError(stage, e) {
  const now = Date.now();
  if (now - lastErrorAt > 5000) {
    lastErrorAt = now;
    send({ event: 'error', stage, error: String(e), stack: e && e.stack });
  }
}

// Return the gate whose collision span still intersects or lies ahead of the bird.
// A gate stays "active" for 35.5 px behind its centre, not merely until scoring at X.
function activeGate(s) {
  const count = r32(s, F.simGateCount);
  if (count <= 0) return null;
  const scroll = rf(s, F.simScroll);
  const gates = s.add(F.simGates).readPointer();
  for (let i = 0; i < Math.min(count, 8); i++) {
    const g = gates.add(i * F.gateSize);
    const x = g.readFloat();
    if (scroll <= x + 35.5) {
      return {
        i, x, baseY: g.add(4).readFloat(), gap: g.add(8).readFloat(),
        amp: g.add(12).readFloat(), rate: g.add(16).readFloat(), phase: g.add(20).readFloat()
      };
    }
  }
  return null;
}

let lastAim = null;
// Reactive controller validated in a single live run to score 1000 (level 20,
// 8307 flaps, no death). Predict the moving opening's centre at the moment the
// bird crosses it, oscillate around that centre with ~25 px peak-to-peak
// amplitude, and keep tracking the same gate until its trailing collision edge clears.
function decideFlap(s) {
  const phase = r32(s, F.simPhase);
  if (phase !== 1) return;
  const y = rf(s, F.simY);
  const scroll = rf(s, F.simScroll);
  const speed = rf(s, F.simSpeed);
  const time = rf(s, F.simTime);
  const g = activeGate(s);
  if (!g) { lastAim = null; return; }
  let tc = (g.x - scroll) / speed;
  if (tc < 0) tc = 0;
  let center = g.baseY;
  if (g.amp > 0) center += g.amp * Math.sin(Math.fround((time + tc) * g.rate + g.phase));
  const aim = center + CONFIG.aimBias;
  lastAim = { center, aim, secondsToCross: tc, gateIndex: g.i, gap: g.gap, amp: g.amp };
  if (y < aim - CONFIG.margin) pressField();
}

function bindGame(g) {
  game = g;
  sim = game.add(F.gameSim).readPointer();
  const app = game.add(F.gameApp).readPointer();
  os = app.add(F.appOS).readPointer();
  fieldMi = gm(getClass(game), cs('FieldPress'), 0);
  lastMode = -1; lastRunId = -1; lastScore = -1; lastLogStep = -1;
  deathLogged = false;
  if (runStartAt === 0) runStartAt = Date.now();
  const pr = getProgress();
  send({ event: 'attached', reattached: startedAt > 0 && attempts > 0, game: game.toString(), progress: pr, state: snapshot(sim) });
}

Interceptor.attach(base.add(profile.tick), { onEnter(args) { // CaggyGame.Tick
  try {
    // Also supports closing and reopening Caggy Bird while the launcher keeps running.
    if (game === null || !args[0].equals(game)) bindGame(args[0]);
    // Emulate the mouse resting on the open phone so the game does not auto-pause.
    os.add(F.osHasPointer).writeU8(1);
    // If the phone game is auto-paused, the normal field press starts its
    // "tap to resume" countdown. No other state is changed.
    const m = r32(game, F.gameMode);
    if (m === 3 && !inMaintenance) pressField();
  } catch (e) { reportError('tick', e); }
}});

Interceptor.attach(base.add(profile.stepOnce), { onEnter(args) { // CaggySim.StepOnce
  if (game === null || !args[0].equals(sim)) return;
  try {
    const s = args[0];
    const mode = r32(game, F.gameMode);
    const phase = r32(s, F.simPhase);
    const runId = r32(game, F.gameRunId);
    if (mode !== lastMode) {
      lastMode = mode;
      send({ event: 'mode', mode, clock: rf(game, F.gameClock), state: snapshot(s), progress: getProgress() });
    }
    if (mode === 1 && phase === 0) { // Title/Ready: normal first click starts a run.
      pressField();
      const afterRun = r32(game, F.gameRunId);
      // NewRun() increments the run id before the title is shown; a run is
      // counted here when its normal first field press actually starts flight.
      if (r32(s, F.simPhase) === 1 && afterRun !== lastRunId) {
        attempts++; lastRunId = afterRun; lastScore = -1; deathLogged = false; runStartAt = Date.now();
        send({ event: 'attempt-start', attempt: attempts, runId: afterRun, seed: '0x' + ru(game, F.gameRunSeed).toString(16), progress: getProgress() });
      }
      return;
    }
    if (mode === 2) { // Playing
      if (phase === 1) {
        if (runId !== lastRunId) { // Adopt a run already in flight (e.g. after a reopened app).
          attempts++; lastRunId = runId; lastScore = -1; deathLogged = false; runStartAt = Date.now();
          send({ event: 'attempt-adopted', attempt: attempts, runId, progress: getProgress() });
        }
        const score = r32(s, F.simScore);
        if (score !== lastScore) {
          lastScore = score;
          const milestone = score < 1000 ? 10 : 100;
          if (score % milestone === 0) {
            send({ event: 'score', score, level: r32(s, F.simLevel), flaps: r32(game, F.gameFlapCount), progress: getProgress() });
          }
        }
        decideFlap(s);
        const step = r32(s, F.simSteps);
        if (step - lastLogStep >= CONFIG.logEverySteps) {
          lastLogStep = step;
          send({ event: 'progress', state: snapshot(s), aim: lastAim });
        }
      } else if (phase >= 2 && !deathLogged) { // Falling or Down after a crash.
        deathLogged = true;
        send({ event: 'run-ended', score: r32(s, F.simScore), level: r32(s, F.simLevel), progress: getProgress(), state: snapshot(s), lastAim, elapsedMs: Date.now() - runStartAt });
      }
      return;
    }
    if (mode === 5 && phase >= 2) { // Over: normal field click retries after guard.
      if (rf(game, F.gameClock) >= rf(game, F.gameOverGuard)) {
        pressField();
        send({ event: 'retry', attempts, progress: getProgress() });
      }
      return;
    }
    if (mode === 3 && !inMaintenance) { // Paused between frames: normal press resumes.
      pressField();
    }
  } catch (e) { reportError('step', e); }
}});

send({ event: 'loaded', base: base.toString(), gameVersionProfile: profile.version, config: CONFIG, mode: 'endless' });

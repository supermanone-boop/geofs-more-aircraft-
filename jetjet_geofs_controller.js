(() => {
  'use strict';

  const KEY = '__JETJET_CITATION_LONGITUDE_V5__';
  // All JS/JSON/GLB assets are uploaded directly to the repository root.
  const DEFAULT_ASSET_BASE = 'https://raw.githubusercontent.com/supermanone-boop/geofs-more-aircraft-/main/';
  const MANIFEST_URL = 'jetjet_animations.json';
  const DEF_URL = 'aircraft.json';
  const MODEL_FILE = 'jetjet.glb';
  const PHYSICS_URL = 'jetjet_physics.json';
  const NODES_URL = 'jetjet_nodes.json';
  const CONTROL_MAP_URL = 'jetjet_control_map.json';
  const CONFIG = {
    name: 'Citation Longitude — JetJet GLB (Model-derived)' ,
    id: 'jetjet-citation-longitude-v5',
    // Coefficient-only airfoil augmenters are real GeoFS physics parts (no 'area' field).
    flapLiftFactorEach: 0.55,
    flapDragFactorEach: 0.12,
    spoilerNegativeLiftEach: 0.16,
    spoilerDragFactorEach: 0.35,
    aileronLiftFactorEach: 0.12,
    elevatorLiftFactor: 0.22,
    rudderSideForceFactor: 0.22,
    maxAirspeedKias: 325,
    maxMach: 0.84,
    vfeKias: [250, 230, 180],
    tireRadiusM: { nose: 0.2049, left: 0.3311, right: 0.3311 },
    // Camera modes remain native GeoFS modes; no camera definition/FOV/zoom values are modified.
    wheelNodes: ['CenterWheel', 'LeftWheel', 'RightWheel']
  };

  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, Number.isFinite(+v) ? +v : a));
  const nval = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
  const as01 = v => clamp(v, 0, 0.9999);
  const byName = (items, name) => items.find(x => String(x?.name || '').toLowerCase() === String(name).toLowerCase());

  function stopPrevious() {
    const old = window[KEY];
    if (old && typeof old.stop === 'function') {
      try { old.stop(); } catch (e) { console.warn('[JetJet] Previous instance cleanup:', e); }
    }
  }

  function waitForGeoFS(timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = () => {
        const G = window.geofs;
        if (G?.aircraft?.instance && G?.api && G?.camera && G?.animation) return resolve(G);
        if (Date.now() - started > timeoutMs) return reject(new Error('GeoFS runtime did not become ready in 30 seconds.'));
        setTimeout(poll, 250);
      };
      poll();
    });
  }

  function normalizeBaseUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) throw new Error('Asset root URL is missing.');
    const u = new URL(s, location.href);
    if (!/^https?:$/.test(u.protocol)) throw new Error('Use an http(s) asset root URL.');
    return u.href.endsWith('/') ? u.href : u.href + '/';
  }

  function utf8B64(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`);
    return response.json();
  }

  function getControls(G) { return window.controls || G.controls || G.aircraft?.instance?.controls || {}; }
  function getAnimValues(G) { return G.animation?.values || window.geofs?.animation?.values || {}; }

  function readFirst(obj, keys, fallback = 0) {
    for (const key of keys) {
      const v = obj?.[key];
      if (Number.isFinite(Number(v))) return Number(v);
      if (v && Number.isFinite(Number(v.value))) return Number(v.value);
      if (v && Number.isFinite(Number(v.position))) return Number(v.position);
    }
    return fallback;
  }

  function getPart(ac, name) {
    return ac?.parts?.[name] || ac?.parts?.[name.toLowerCase()] || null;
  }

  function findCesiumModel(ac) {
    const all = Object.values(ac?.parts || {});
    for (const p of all) {
      const candidates = [
        p?.object3d?.model?._model,
        p?.object3d?._model,
        p?.model?._model,
        p?.object3d?.model,
        p?.model
      ];
      for (const m of candidates) if (m?.activeAnimations?.add && m?.readyPromise) return m;
    }
    return null;
  }

  function allTargets(animation) {
    return (animation?.targetNodes || []).map(t => t.name);
  }

  function makeConflictIndex(manifest) {
    const targetPath = new Map();
    for (const a of manifest) {
      for (const target of a.targetNodes || []) {
        for (const path of a.paths || []) {
          const key = `${target.index}:${path}`;
          if (!targetPath.has(key)) targetPath.set(key, []);
          targetPath.get(key).push(a.name);
        }
      }
    }
    const conflictGroups = [];
    const seen = new Set();
    for (const arr of targetPath.values()) {
      const uniq = [...new Set(arr)];
      if (uniq.length > 1) {
        const key = uniq.slice().sort().join('|');
        if (!seen.has(key)) { seen.add(key); conflictGroups.push(uniq); }
      }
    }
    const conflictByName = new Map();
    for (const group of conflictGroups) for (const name of group) conflictByName.set(name, group);
    return { conflictGroups, conflictByName };
  }

  function getAircraftDefinitionRuntime(G) {
    return G.aircraft?.instance?.definition || {};
  }

  function createRuntime(G, manifest, physics, nodes, controlMap) {
    const state = {
      G, ac: G.aircraft.instance, manifest, physics, nodes, controlMap,
      model: null,
      active: true,
      frameCallbackId: null,
      clickHandler: null,
      pointerMoveHandler: null,
      pointerUpHandler: null,
      panel: null,
      activeAnimations: new Map(),
      pendingTimers: new Set(),
      phase: new Map(),
      manual: new Set(),
      conflict: makeConflictIndex(manifest),
      prevT: performance.now(),
      wheelPhase: { nose: 0, left: 0, right: 0 },
      turbinePhase: { left: 0, right: 0 },
      throttleDrag: false,
      selectedTab: 'flight',
      search: '',
      flapStep: 0,
      spoiler: 0,
      gear: 1,
      parkingBrake: false,
      reverser: 0,
      autoGroundSpoilers: false,
      throttlePointerId: null,
      throttleStartY: null,
      throttleStartValue: null,
      uiElapsed: 0,
      uiRefreshAccumulator: 0,
      lastAero: { coefficients: null },
      cameraIndices: {},
      cameraAddedIndices: [],
      cameraOriginalModes: null,
      status: { modelReady: false, clipCount: 0, errors: [], cameraFovTouched: false, nodes: nodes?.length || 0 },
      originals: {}
    };
    for (const a of manifest) state.phase.set(a.name, 0);
    return state;
  }

  function addClip(state, clip) {
    if (state.activeAnimations.has(clip.name)) return true;
    const group = state.conflict.conflictByName.get(clip.name);
    if (group) {
      // Conflicting animation clips target the same glTF node/property. Only one may be active at a time.
      for (const other of group) {
        if (other === clip.name) continue;
        const current = state.activeAnimations.get(other);
        if (current) {
          try { state.model.activeAnimations.remove(current); } catch (_) {}
          state.activeAnimations.delete(other);
        }
      }
    }
    try {
      const active = state.model.activeAnimations.add({
        name: clip.name,
        loop: state.G.Cesium?.ModelAnimationLoop?.REPEAT ?? window.Cesium?.ModelAnimationLoop?.REPEAT,
        removeOnStop: false,
        animationTime: (duration) => Math.max(0, Math.min(duration, duration * as01(state.phase.get(clip.name) ?? 0)))
      });
      state.activeAnimations.set(clip.name, active);
      return true;
    } catch (e) {
      state.status.errors.push(`Animation ${clip.name}: ${e.message}`);
      return false;
    }
  }

  async function attachAnimations(state) {
    const model = findCesiumModel(state.ac);
    if (!model) throw new Error('GLB Cesium model was not found under ac.parts. Verify the root part and model URL.');
    state.model = model;
    await model.readyPromise;
    if (!state.active) return;
    for (const clip of state.manifest) {
      // Keep one representative active for clips that conflict on the same node/property.
      const group = state.conflict.conflictByName.get(clip.name);
      if (group && group[0] !== clip.name) continue;
      addClip(state, clip);
    }
    state.status.modelReady = true;
    state.status.clipCount = state.activeAnimations.size;
    bindAutomaticAnimations(state);
    const live=findFlightValues(state.G); state.flapStep=live.flapStep; state.gear=live.gear; state.spoiler=live.spoiler;
    buildCameraModes(state);
  }

  function getPhase(state, name) { return as01(state.phase.get(name) ?? 0); }
  function setPhase(state, name, value, fromUser = false) {
    if (!state.manifest.some(a => a.name === name)) return false;
    if (fromUser) state.manual.add(name);
    if (!state.activeAnimations.has(name)) {
      const clip = byName(state.manifest, name);
      if (clip) addClip(state, clip);
    }
    state.phase.set(name, as01(value));
    return true;
  }

  function setClipGroup(state, names, phase) {
    for (const name of names) setPhase(state, name, phase, false);
  }

  function autoPhase(state, name, phase) {
    if (state.manual.has(name)) return;
    if (!state.activeAnimations.has(name)) {
      const clip = byName(state.manifest, name);
      if (clip) addClip(state, clip);
    }
    state.phase.set(name, as01(phase));
  }

  function findFlightValues(G) {
    const av = getAnimValues(G);
    const ac = G.aircraft?.instance;
    const ctr = getControls(G);
    const throttle = clamp(readFirst(ctr, ['throttle'], readFirst(av, ['throttle','throttlePosition','throttleValue'], 0)));
    const pitch = clamp(readFirst(ctr, ['pitch'], readFirst(av, ['pitch','pitchInput','elevator','elevatorPosition'], 0)), -1, 1);
    const roll = clamp(readFirst(ctr, ['roll'], readFirst(av, ['roll','rollInput','aileron','aileronPosition'], 0)), -1, 1);
    const yaw = clamp(readFirst(ctr, ['yaw'], readFirst(av, ['yaw','yawInput','rudder','rudderPosition'], 0)), -1, 1);
    const trimRaw = readFirst(ctr, ['elevatorTrim'], readFirst(av, ['trim','elevatorTrim','trimPosition'], 0));
    const trimMin = readFirst(ctr, ['elevatorTrimMin'], -1);
    const trimMax = readFirst(ctr, ['elevatorTrimMax'], 1);
    const trim = clamp((trimRaw - trimMin) / Math.max(0.0001, trimMax - trimMin));
    const flapObj = ctr?.flaps;
    const flapMax = Math.max(1, readFirst(flapObj, ['maxPosition'], 3));
    const flap = clamp(readFirst(flapObj, ['position'], readFirst(av, ['flapsPosition','flaps'], 0)) / flapMax);
    const spoiler = clamp(readFirst(ctr?.airbrakes, ['position'], readFirst(av, ['airbrakesPosition','airbrakes','spoilers'], 0)));
    const gear = clamp(readFirst(ctr?.gear, ['position'], readFirst(av, ['gearPosition','gear'], 1)));
    // GeoFS documents animation.values.rollingSpeed in metres/second; it is the primary tyre-speed source.
    let groundSpeedMps = readFirst(av, ['rollingSpeed','groundSpeedMps','groundspeedMps'], NaN);
    if (!Number.isFinite(groundSpeedMps)) {
      const knots = readFirst(av, ['groundSpeedKnots','groundSpeedKts'], NaN);
      const kmh = readFirst(av, ['groundSpeedKmh','groundSpeedKph'], NaN);
      const raw = readFirst(av, ['groundSpeed','groundspeed','speed'], readFirst(ac, ['groundSpeed','speed'], 0));
      groundSpeedMps = Number.isFinite(knots) ? knots * 0.514444 : Number.isFinite(kmh) ? kmh / 3.6 : raw * 0.514444;
    }
    groundSpeedMps = Math.max(0, Number.isFinite(groundSpeedMps) ? groundSpeedMps : 0);
    const groundContact = !!(av.onGround ?? av.groundContact ?? ac?.onGround ?? G.flight?.onGround ?? false);
    const engine1 = ac?.engines?.[0] || ac?.engine1 || ac;
    const engine2 = ac?.engines?.[1] || ac?.engine2 || ac;
    const rpm1 = readFirst(engine1, ['n1','N1','rpm','rpmPercent'], readFirst(av, ['engine1N1','n1_1','rpm1'], throttle * 100));
    const rpm2 = readFirst(engine2, ['n1','N1','rpm','rpmPercent'], readFirst(av, ['engine2N1','n1_2','rpm2'], throttle * 100));
    const rpmRatio1 = clamp(rpm1 > 100 ? rpm1 / 10000 : rpm1 / 100);
    const rpmRatio2 = clamp(rpm2 > 100 ? rpm2 / 10000 : rpm2 / 100);
    const airspeedKias = readFirst(av, ['airspeedKias','kias','indicatedAirspeed','airspeed'], 0);
    const mach = readFirst(av, ['mach','machNumber'], 0);
    const brake = clamp(readFirst(ctr, ['brakes'], readFirst(av, ['brakes','brakePosition'], 0)));
    return { throttle, pitch, roll, yaw, trim, flap, flapStep: Math.round(flap * 3), spoiler, gear,
      groundSpeedMps, groundContact, rpm1: rpmRatio1, rpm2: rpmRatio2, airspeedKias, mach, brake,
      engineOn: !!ctr?.engine?.on, autopilotOn: !!ctr?.autopilot?.on };
  }

  function writeThrottle(state, value) {
    const v = clamp(value);
    const c = getControls(state.G);
    const av = getAnimValues(state.G);
    if (typeof c.throttle === 'number') c.throttle = v;
    if (typeof c.setThrottle === 'function') c.setThrottle(v);
    if (typeof state.G.animation?.setValue === 'function') {
      try { state.G.animation.setValue('throttle', v); } catch (_) {}
    }
    av.throttle = v;
    setClipGroup(state, ['ENGINE_Lever_Throttle_1','ENGINE_Lever_Throttle_2'], v);
    refreshUi(state);
  }

  function runSetter(c, name) {
    const setter = c?.setters?.[name];
    if (setter && typeof setter.set === 'function') { setter.set(); return true; }
    return false;
  }

  function commandGear(state, extended) {
    const c = getControls(state.G);
    const target = extended ? 1 : 0;
    const current = clamp(readFirst(c?.gear, ['positionTarget','position'], findFlightValues(state.G).gear));
    state.gear = target;
    if (Math.abs(current - target) > 0.45) {
      if (!runSetter(c, 'setGear')) {
        if (c.gear && typeof c.gear === 'object') {
          c.gear.positionTarget = target;
          c.gear.target = target;
        }
      }
    }
    // All three GLB gear clips follow the live GeoFS gear position in frameUpdate; do not snap them to the target.
    refreshUi(state);
  }

  function commandFlaps(state, step) {
    const c = getControls(state.G);
    const n = Math.max(0, Math.min(3, Math.round(Number(step))));
    const ctrl = c.flaps || {};
    const maxPosition = Math.max(1, nval(ctrl.maxPosition, 3));
    const currentRaw = nval(ctrl.positionTarget, nval(ctrl.position, 0));
    const currentStep = Math.round(clamp(currentRaw / maxPosition) * 3);
    state.flapStep = n;
    const diff = n - currentStep;
    const setterName = diff > 0 ? 'setFlapsDown' : 'setFlapsUp';
    if (diff !== 0 && c.setters?.[setterName]?.set) {
      for (let i = 0; i < Math.abs(diff); i++) runSetter(c, setterName);
    } else if (ctrl && typeof ctrl === 'object') {
      const target = maxPosition * n / 3;
      ctrl.positionTarget = target;
      ctrl.target = target;
      // In builds without discrete flap setters, keep the official controls.flaps target populated.
      if (typeof c.setPartAnimationDelta === 'function') {
        try { c.setPartAnimationDelta(ctrl); } catch (_) { /* target fields remain the fallback */ }
      }
    }
    if (typeof state.G.animation?.setValue === 'function') {
      try { state.G.animation.setValue('flaps', n / 3); } catch (_) {}
    }
    refreshUi(state);
  }

  function commandSpoiler(state, value) {
    const v = clamp(value);
    state.spoiler = v;
    const c = getControls(state.G);
    if (c.airbrakes && typeof c.airbrakes === 'object') {
      // GeoFS' airbrakes.position is the native flight-control state; do not call the flap animator for it.
      c.airbrakes.position = v;
      c.airbrakes.positionTarget = v;
      c.airbrakes.target = v;
    }
    if (typeof state.G.animation?.setValue === 'function') {
      try { state.G.animation.setValue('airbrakes', v); } catch (_) {}
    }
    refreshUi(state);
  }

  function commandReverse(state, value) {
    const c = getControls(state.G);
    const v = value ? 1 : 0;
    state.reverser = v;
    const done = runSetter(c, v ? 'setReverseFull' : 'setReverseNone');
    if (!done && c.setters?.toggleReverse?.set) runSetter(c, 'toggleReverse');
    getAnimValues(state.G).reverse = v;
    autoPhase(state, 'l_reverse_key', v);
    autoPhase(state, 'r_reverse_key', v);
    autoPhase(state, 'ENGINE_Switch_Reverse_1', v);
    autoPhase(state, 'ENGINE_Switch_Reverse_2', v);
    refreshUi(state);
  }

  function commandParkingBrake(state, enabled) {
    const c = getControls(state.G);
    const next = !!enabled;
    if (next !== state.parkingBrake) runSetter(c, 'toggleParkingBrake');
    state.parkingBrake = next;
    refreshUi(state);
  }

  function commandEngine(state, enabled) {
    const c = getControls(state.G);
    if (c.engine && typeof c.engine === 'object') c.engine.on = !!enabled;
    state.engineOn = !!enabled;
    refreshUi(state);
  }

  function commandAutopilot(state, enabled) {
    const c = getControls(state.G);
    const ap = c.autopilot;
    if (!ap) return false;
    if (enabled && typeof ap.turnOn === 'function') ap.turnOn();
    else if (!enabled && typeof ap.turnOff === 'function') ap.turnOff();
    else if (typeof ap.toggle === 'function' && !!ap.on !== !!enabled) ap.toggle();
    state.autopilotOn = !!enabled;
    refreshUi(state);
    return true;
  }

  function applyAeroModifiers(state, values) {
    const ac = state.ac;
    const f = clamp(values.flap);
    const spoiler = clamp(values.spoiler);
    const roll = clamp(values.roll, -1, 1);
    const pitch = clamp(values.pitch, -1, 1);
    const yaw = clamp(values.yaw, -1, 1);
    const definitions = ac?.definition?.parts || [];
    const getPair = name => ({ part:getPart(ac,name), def:definitions.find(p => p.name === name) });
    const coeffs = {};
    // These exact coefficient-only AirfoilParts are declared at the four measured flap pivots.
    for (const name of ['FlapForce_L1','FlapForce_L2','FlapForce_R1','FlapForce_R2']) {
      coeffs[name] = { lift:CONFIG.flapLiftFactorEach*f, drag:CONFIG.flapDragFactorEach*f };
    }
    // All six spoiler stations add negative lift (lift dump) and profile drag in the live GeoFS force model.
    for (const name of ['SpoilerForce_L1','SpoilerForce_L2','SpoilerForce_L3','SpoilerForce_R1','SpoilerForce_R2','SpoilerForce_R3']) {
      coeffs[name] = { lift:-CONFIG.spoilerNegativeLiftEach*spoiler, drag:CONFIG.spoilerDragFactorEach*spoiler };
    }
    // Differential roll force at the two GLB aileron hinges.
    coeffs.AileronForce_L = { lift:CONFIG.aileronLiftFactorEach*roll, drag:Math.abs(roll)*0.025 };
    coeffs.AileronForce_R = { lift:-CONFIG.aileronLiftFactorEach*roll, drag:Math.abs(roll)*0.025 };
    // Elevator and rudder force stations are placed on their actual GLB hinge locations.
    coeffs.ElevatorForce_L = { lift:-CONFIG.elevatorLiftFactor*pitch, drag:Math.abs(pitch)*0.025 };
    coeffs.ElevatorForce_R = { lift:-CONFIG.elevatorLiftFactor*pitch, drag:Math.abs(pitch)*0.025 };
    coeffs.RudderForce = { lift:CONFIG.rudderSideForceFactor*yaw, drag:Math.abs(yaw)*0.035 };

    const report = {};
    if (!state.originals.aero) state.originals.aero = {};
    for (const [name, value] of Object.entries(coeffs)) {
      const pair = getPair(name);
      const objects = [pair.part, pair.def].filter(Boolean);
      if (!objects.length) continue;
      if (!state.originals.aero[name]) {
        state.originals.aero[name] = {
          lift:nval(pair.part?.liftFactor, nval(pair.def?.liftFactor, 0)),
          drag:nval(pair.part?.dragFactor, nval(pair.def?.dragFactor, 0))
        };
      }
      for (const obj of objects) {
        obj.liftFactor = value.lift;
        obj.dragFactor = value.drag;
      }
      report[name] = { liftFactor:value.lift, dragFactor:value.drag };
    }
    state.lastAero = {
      physicalPartsUpdated:Object.keys(report),
      physicalPartCount:Object.keys(report).length,
      flapLiftPerStation:CONFIG.flapLiftFactorEach*f,
      flapDragPerStation:CONFIG.flapDragFactorEach*f,
      spoilerNegativeLiftPerStation:-CONFIG.spoilerNegativeLiftEach*spoiler,
      spoilerDragPerStation:CONFIG.spoilerDragFactorEach*spoiler,
      aileronDifferential:roll*CONFIG.aileronLiftFactorEach,
      elevatorCommand:-pitch*CONFIG.elevatorLiftFactor,
      rudderSideForce:yaw*CONFIG.rudderSideForceFactor
    };
  }

  function bindAutomaticAnimations(state) {
    const mapping = {
      'HANDLING_Elevator': v => (v.pitch + 1) * 0.5,
      'HANDLING_Aileron_L': v => (v.roll + 1) * 0.5,
      'HANDLING_Aileron_R': v => (1 - v.roll) * 0.5,
      'HANDLING_Rudder': v => (v.yaw + 1) * 0.5,
      'HANDLING_ElevatorTrim': v => v.trim,
      'HANDLING_Flaps_L': v => v.flap,
      'HANDLING_Flaps_R': v => v.flap,
      'HANDLING_Lever_Flaps': v => v.flap,
      'HANDLING_Spoiler_L1': v => v.spoiler,
      'HANDLING_Spoiler_L2': v => v.spoiler,
      'HANDLING_Spoiler_L3': v => v.spoiler,
      'HANDLING_Spoiler_R1': v => v.spoiler,
      'HANDLING_Spoiler_R2': v => v.spoiler,
      'HANDLING_Spoiler_R3': v => v.spoiler,
      'HANDLING_Lever_Spoilers': v => v.spoiler,
      'ENGINE_Lever_Throttle_1': v => v.throttle,
      'ENGINE_Lever_Throttle_2': v => v.throttle,
      'GEAR_Center': v => v.gear,
      'GEAR_Left': v => v.gear,
      'GEAR_Right': v => v.gear,
      'GEAR_Steering': v => v.groundContact ? (v.yaw + 1) * 0.5 : 0.5,
      'HANDLING_YOKE_Lever_StickForeAft': v => (v.pitch + 1) * 0.5,
      'HANDLING_YOKE_Lever_StickLR': v => (v.roll + 1) * 0.5,
      'HANDLING_Wheel_Steering': v => v.groundContact ? (v.yaw + 1) * 0.5 : 0.5,
      'HANDLING_RudderPedals': v => (v.yaw + 1) * 0.5,
      'HANDLING_Wheel_Steering': v => v.groundContact ? (v.yaw + 1) * 0.5 : 0.5,
      'HANDLING_RudderPedals_Brake_l': v => v.brake,
      'HANDLING_RudderPedals_Brake_r': v => v.brake,
      'l_reverse_key': v => state.reverser,
      'r_reverse_key': v => state.reverser
    };
    state.autoMap = mapping;
  }

  function updateAnimations(state, values, dt) {
    const map = state.autoMap;
    for (const [name, fn] of Object.entries(map)) {
      if (!state.manual.has(name)) autoPhase(state, name, fn(values));
    }
    // Turbine rotation uses the two actual engine animation clips. RPM/N1 is preferred; throttle is a safe visual fallback only.
    const e1 = Math.max(0.015, values.rpm1 || values.throttle * 0.94);
    const e2 = Math.max(0.015, values.rpm2 || values.throttle * 0.94);
    state.turbinePhase.left = (state.turbinePhase.left + dt * (0.2 + 34 * e1)) % 1;
    state.turbinePhase.right = (state.turbinePhase.right + dt * (0.2 + 34 * e2)) % 1;
    if (!state.manual.has('ENGINE_Turbine_1')) autoPhase(state, 'ENGINE_Turbine_1', state.turbinePhase.left);
    if (!state.manual.has('ENGINE_Turbine_2')) autoPhase(state, 'ENGINE_Turbine_2', state.turbinePhase.right);
    const rN = CONFIG.tireRadiusM.nose, rM = CONFIG.tireRadiusM.left;
    const rolling = values.groundContact ? values.groundSpeedMps : 0;
    const revsN = rolling / (2 * Math.PI * rN);
    const revsM = rolling / (2 * Math.PI * rM);
    for (const [key, clip, rps] of [['nose','GEAR_Center_Tire',revsN],['left','GEAR_Left_Tire',revsM],['right','GEAR_Right_Tire',revsM]]) {
      state.wheelPhase[key] = (state.wheelPhase[key] + Math.max(0,rps) * dt) % 1;
      if (!state.manual.has(clip)) autoPhase(state, clip, state.wheelPhase[key]);
    }
    // Brake animations are separate from rudder input; the two pedal clips are updated from the native brake value.
    if (!state.manual.has('HANDLING_RudderPedals_Brake_l')) autoPhase(state, 'HANDLING_RudderPedals_Brake_l', values.brake);
    if (!state.manual.has('HANDLING_RudderPedals_Brake_r')) autoPhase(state, 'HANDLING_RudderPedals_Brake_r', values.brake);
  }

  function frameUpdate(state) {
    if (!state.active) return;
    const now = performance.now();
    const dt = clamp((now - state.prevT) / 1000, 0, 0.05);
    state.prevT = now;
    const values = findFlightValues(state.G);
    state.flapStep = values.flapStep;
    state.gear = values.gear;
    state.spoiler = values.spoiler;
    state.parkingBrake = !!(getControls(state.G).parkingBrake ?? state.parkingBrake);
    if (state.autoGroundSpoilers) {
      const shouldDeploy = values.groundContact && values.airspeedKias > 70 && values.throttle < 0.25;
      const shouldRetract = !values.groundContact || values.throttle > 0.4;
      if (shouldDeploy && values.spoiler < 0.95) commandSpoiler(state, 1);
      else if (shouldRetract && values.spoiler > 0.05) commandSpoiler(state, 0);
    }
    updateAnimations(state, values, dt);
    applyAeroModifiers(state, values);
    values.status = values.airspeedKias > CONFIG.maxAirspeedKias || (values.mach > CONFIG.maxMach && values.mach > 0);
    state.liveValues = values;
    state.uiRefreshAccumulator += dt;
    if (state.uiRefreshAccumulator >= 0.18) { state.uiRefreshAccumulator = 0; refreshUi(state); }
  }

  function getScene(state) {
    return state.G.api?.viewer?.scene || state.G.api?.scene || null;
  }

  function getPickNodeName(pick) {
    const candidates = [pick?.node?.name, pick?.id?.name, pick?.primitive?.name, pick?.primitive?._node?.name,
      pick?.content?.getFeature?.(0)?.getProperty?.('name')];
    return candidates.find(x => typeof x === 'string' && x.length) || '';
  }

  function findAnimationForNode(state, nodeName) {
    const exact = state.manifest.filter(a => allTargets(a).includes(nodeName));
    return exact.length ? exact : state.manifest.filter(a => a.name === nodeName || a.name.endsWith(nodeName));
  }

  function actionForCockpitNode(state, nodeName) {
    const n = String(nodeName || '').toLowerCase();
    if (n.includes('engine_lever_throttle')) { state.throttleDrag = true; state.throttlePointerId = state.lastPointerId ?? null; state.throttleStartY = state.lastClientY ?? null; state.throttleStartValue = findFlightValues(state.G).throttle; return 'throttle'; }
    if (n.includes('lever_spoiler')) { commandSpoiler(state, findFlightValues(state.G).spoiler > 0.5 ? 0 : 1); return 'spoiler'; }
    if (n.includes('lever_flap')) { commandFlaps(state, (findFlightValues(state.G).flapStep + 1) % 4); return 'flaps'; }
    if (n.includes('gear') && (n.includes('lever') || n.includes('switch'))) { commandGear(state, findFlightValues(state.G).gear < 0.5); return 'gear'; }
    if (n.includes('parking') && (n.includes('brake') || n.includes('switch'))) { commandParkingBrake(state, !state.parkingBrake); return 'parking-brake'; }
    if (n.includes('reverse')) { commandReverse(state, state.reverser < 0.5); return 'reverser'; }
    if (n.includes('autopilot_push_autopilot')) { commandAutopilot(state, !getControls(state.G)?.autopilot?.on); return 'autopilot'; }
    if (n.includes('autopilot_push_disconnect')) { commandAutopilot(state, false); return 'autopilot-disconnect'; }
    if (n.includes('engine_push_starter') || n.includes('fuel_push_runstop')) { commandEngine(state, !getControls(state.G)?.engine?.on); return 'engine'; }
    if (n.includes('autogroundspoilers')) { state.autoGroundSpoilers = !state.autoGroundSpoilers; if (!state.autoGroundSpoilers) commandSpoiler(state,0); return 'auto-ground-spoilers'; }
    if (n.includes('push_flapsreset')) { commandFlaps(state,0); return 'flaps-reset'; }
    const clips = findAnimationForNode(state, nodeName);
    if (clips.length) {
      const clip = clips[0];
      state.manual.add(clip.name);
      if (n.includes('push') || n.includes('button')) {
        setPhase(state, clip.name, 1, true);
        const timer = setTimeout(() => { if (state.active) setPhase(state, clip.name, 0, true); }, Math.max(120, clip.durationSeconds * 1000));
        state.pendingTimers.add(timer);
      } else {
        setPhase(state, clip.name, getPhase(state, clip.name) > 0.5 ? 0 : 1, true);
      }
      return 'animation';
    }
    return null;
  }

  function installCockpitPicking(state) {
    const scene = getScene(state);
    const canvas = scene?.canvas;
    if (!canvas || typeof scene.pick !== 'function') throw new Error('Cesium scene canvas/picking API is unavailable.');
    state.clickHandler = ev => {
      if (!state.active || ev.button !== 0) return;
      const cameraName = String(state.G.camera?.currentDefinition?.name || '').toLowerCase();
      if (!cameraName.includes('cockpit') && !state.G.camera?.currentDefinition?.insideView) return;
      const rect = canvas.getBoundingClientRect();
      const C = window.Cesium;
      const pos = C?.Cartesian2 ? new C.Cartesian2(ev.clientX - rect.left, ev.clientY - rect.top) : {x: ev.clientX - rect.left, y: ev.clientY - rect.top};
      let pick;
      try { pick = scene.pick(pos); } catch (_) { return; }
      state.lastPointerId = ev.pointerId;
      state.lastClientY = ev.clientY;
      const pickedNames = [];
      let pickedNode = pick?.node || pick?.primitive?._node || null;
      for (let i = 0; pickedNode && i < 6; i++, pickedNode = pickedNode.parent || pickedNode._parent) {
        const nm = pickedNode.name || pickedNode._name; if (typeof nm === 'string' && nm && !pickedNames.includes(nm)) pickedNames.push(nm);
      }
      const directName = getPickNodeName(pick); if (directName && !pickedNames.includes(directName)) pickedNames.unshift(directName);
      let nodeName = ''; let action = null;
      for (const candidate of pickedNames) { action = actionForCockpitNode(state, candidate); if (action) { nodeName = candidate; break; } }
      if (!action) return;
      // Capture only recognised throttle drags; other controls stop only the corresponding click event.
      if (action === 'throttle') {
        state.throttlePointerId = ev.pointerId;
        state.throttleStartY = ev.clientY;
        state.throttleStartValue = findFlightValues(state.G).throttle;
        try { canvas.setPointerCapture?.(ev.pointerId); } catch (_) {}
      }
      // Stop propagation only for a recognised cockpit control hit. Do not install global wheel/FOV handlers.
      ev.preventDefault(); ev.stopPropagation();
      state.lastPicked = { nodeName, action, time: Date.now() };
      refreshUi(state);
    };
    state.pointerMoveHandler = ev => {
      if (!state.active || !state.throttleDrag) return;
      if (state.throttlePointerId != null && ev.pointerId != null && state.throttlePointerId !== ev.pointerId) return;
      const startY = Number.isFinite(state.throttleStartY) ? state.throttleStartY : ev.clientY;
      const startValue = Number.isFinite(state.throttleStartValue) ? state.throttleStartValue : findFlightValues(state.G).throttle;
      // Relative 140px lever travel; unrelated camera orbit and mouse-wheel zoom remain untouched.
      writeThrottle(state, clamp(startValue + (startY - ev.clientY) / 140));
      ev.preventDefault(); ev.stopPropagation();
    };
    state.pointerUpHandler = ev => {
      if (state.throttlePointerId == null || ev.pointerId == null || state.throttlePointerId === ev.pointerId) {
        state.throttleDrag = false; state.throttlePointerId = null; state.throttleStartY = null; state.throttleStartValue = null;
      }
    };
    state.pointerCancelHandler = state.pointerUpHandler;
    canvas.addEventListener('pointerdown', state.clickHandler, true);
    canvas.addEventListener('pointermove', state.pointerMoveHandler, true);
    window.addEventListener('pointerup', state.pointerUpHandler, true);
    window.addEventListener('pointercancel', state.pointerCancelHandler, true);
  }

  function findCameraIndex(camera, terms) {
    const modes = camera?.modes || [];
    for (let i = 0; i < modes.length; i++) {
      const n = String(modes[i]?.name || modes[i]?.view || '').toLowerCase();
      if (terms.some(term => n.includes(term))) return i;
    }
    return -1;
  }

  function buildCameraModes(state) {
    const camera = state.G.camera;
    const modes = camera?.modes;
    if (!Array.isArray(modes)) {
      state.status.errors.push('GeoFS native camera modes are unavailable.');
      return;
    }
    state.cameraOriginalModes = modes.slice();
    state.cameraIndices = {
      cockpit: findCameraIndex(camera, ['cockpit']),
      follow: findCameraIndex(camera, ['follow']),
      chase: findCameraIndex(camera, ['chase'])
    };
    for (const [key, index] of Object.entries(state.cameraIndices)) {
      if (index < 0) state.status.errors.push(`Native ${key} camera mode not found; no custom camera definition was injected.`);
    }
  }

  function selectCamera(state, which) {
    const camera = state.G.camera;
    let idx = state.cameraIndices[which];
    if (which === 'cockpit') idx = state.cameraIndices.cockpit;
    if (!Number.isInteger(idx) || idx < 0) return false;
    if (typeof camera.set === 'function') camera.set(idx);
    else if (typeof camera.setMode === 'function') camera.setMode(idx);
    else if (typeof camera.change === 'function') camera.change(idx);
    else return false;
    return true;
  }

  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

  function buildPanel(state) {
    if (state.panel) state.panel.remove();
    const root = document.createElement('div');
    root.id = 'jetjet-v3-panel';
    root.innerHTML = `
      <style>
        #jetjet-v3-panel{position:fixed;z-index:999999;right:10px;top:84px;width:min(390px,calc(100vw - 20px));max-height:calc(100vh - 100px);color:#e9eef5;background:rgba(12,18,28,.96);border:1px solid #53657b;border-radius:12px;box-shadow:0 8px 30px #0008;font:13px/1.35 system-ui,sans-serif;overflow:hidden;}
        #jetjet-v3-panel *{box-sizing:border-box}#jetjet-v3-panel header{padding:10px 12px;background:#1d2a3a;display:flex;align-items:center;justify-content:space-between;font-weight:700}
        #jetjet-v3-panel button,#jetjet-v3-panel input,#jetjet-v3-panel select{font:inherit}#jetjet-v3-panel button{background:#29394d;color:#f4f7fb;border:1px solid #60738b;border-radius:7px;padding:6px 9px;cursor:pointer}
        #jetjet-v3-panel button.primary{background:#176c9a;border-color:#5aaad0}#jetjet-v3-panel button:active{transform:translateY(1px)}
        #jetjet-v3-panel .tabs{display:flex;gap:4px;padding:8px;border-bottom:1px solid #39485a}#jetjet-v3-panel .tabs button{flex:1;padding:7px 3px}
        #jetjet-v3-panel .content{padding:10px;overflow:auto;max-height:calc(100vh - 200px)}#jetjet-v3-panel .row{display:flex;align-items:center;gap:8px;margin:8px 0}#jetjet-v3-panel .row label{flex:1;min-width:0}
        #jetjet-v3-panel input[type=range]{width:45%;accent-color:#45a9d6}#jetjet-v3-panel input[type=number],#jetjet-v3-panel input[type=text],#jetjet-v3-panel select{background:#0a111b;color:#eef;border:1px solid #596a80;border-radius:6px;padding:6px;min-width:0;width:100%}
        #jetjet-v3-panel .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}#jetjet-v3-panel .card{padding:8px;border:1px solid #394a5d;border-radius:8px;margin:7px 0}#jetjet-v3-panel .muted{color:#a9b7c8;font-size:11px}#jetjet-v3-panel .warn{color:#ffca74}#jetjet-v3-panel .good{color:#7de0a1}
        #jetjet-v3-panel .animlist{max-height:52vh;overflow:auto}#jetjet-v3-panel .animrow{display:grid;grid-template-columns:minmax(0,1fr) 80px 34px;gap:5px;align-items:center;padding:7px 0;border-bottom:1px solid #2e3b4d}
        #jetjet-v3-panel .animrow small{display:block;color:#a9b7c8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#jetjet-v3-panel .animrow input[type=range]{width:100%}
        #jetjet-v3-panel .switches{max-height:54vh;overflow:auto}.xbtn{font-weight:bold;padding:2px 8px!important}
      </style>
      <header><span>JETJET · CITATION LONGITUDE v4.1</span><button class="xbtn" data-act="close">×</button></header>
      <div class="tabs"><button data-tab="flight">飛行</button><button data-tab="cameras">カメラ</button><button data-tab="cockpit">コックピット</button><button data-tab="animations">208 Anim</button></div>
      <div class="content" id="jetjet-content"></div>`;
    document.body.appendChild(root);
    root.addEventListener('pointerdown', e => e.stopPropagation());
    root.addEventListener('click', e => e.stopPropagation());
    root.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
    root.querySelector('[data-act=close]').addEventListener('click', () => root.remove());
    root.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { state.selectedTab = b.dataset.tab; renderPanel(state); }));
    state.panel = root;
    renderPanel(state);
  }

  function renderFlight(state) {
    const v = state.liveValues || findFlightValues(state.G);
    return `
      <div class="card"><b>Flight controls</b>
        <div class="row"><label>Throttle</label><output data-readout="throttle">${Math.round(v.throttle*100)}%</output><input data-ctrl="throttle" type="range" min="0" max="1" step="0.01" value="${v.throttle}"></div>
        <div class="row"><label>Flaps</label><output data-readout="flaps">${state.flapStep}/3 · ${[0,10,20,30][state.flapStep]}°</output><button data-act="flapDown">−</button><button data-act="flapUp">+</button><span class="muted">0 / 10 / 20 / 30°*</span></div>
        <div class="row"><label>Spoilers</label><output data-readout="spoilers">${Math.round(v.spoiler*100)}%</output><input data-ctrl="spoiler" type="range" min="0" max="1" step="0.01" value="${v.spoiler}"></div>
        <div class="grid"><button data-act="gearUp">GEAR UP</button><button data-act="gearDown">GEAR DOWN</button><button data-act="reverse">REVERSER</button></div>
        <div class="row"><label>Wheel gear position</label><output data-readout="gear">${Math.round(v.gear*100)}%</output></div>
        <div class="row"><label>Wheel brakes</label><input data-ctrl="brake" type="range" min="0" max="1" step="0.01" value="${v.brake}"></div>
        <div class="row"><label>Parking brake</label><button data-act="parking">${state.parkingBrake?'ON':'OFF'}</button><button data-act="engine">${v.engineOn?'ENGINE OFF':'ENGINE START'}</button><button data-act="autopilot">${v.autopilotOn?'AP OFF':'AP ON'}</button></div>
        <div class="row"><label>Auto ground spoilers</label><button data-act="autoground">${state.autoGroundSpoilers?'ARMED':'DISARMED'}</button></div>
      </div>
      <div class="card"><b>Flight envelope reference</b>
        <div>VMO ${CONFIG.maxAirspeedKias} KIAS · MMO ${CONFIG.maxMach.toFixed(2)}</div>
        <div class="muted">VFE: Flaps 1 ${CONFIG.vfeKias[0]} · Flaps 2 ${CONFIG.vfeKias[1]} · Full ${CONFIG.vfeKias[2]} KIAS</div>
        <div class="muted">Airspeed ${Math.round(v.airspeedKias)} KIAS · Mach ${v.mach.toFixed(2)}</div>
        <div class="${v.status?'warn':'good'}">${v.status?'OVERSPEED / MACH LIMIT WARNING':'Within configured speed envelope (data availability dependent)'}</div>
        <div class="muted">*Flap detents are simulation tuning values, not certified AFM limits. VFE/stall values are estimates for the simulation.</div>
      </div>
      <div class="card"><b>Model-derived parts</b><div>3 independently defined wheel contacts · 6 spoiler force points · 4 flap force points · 2 engines · 5 fuselage contacts · 208 GLB clips</div><div class="muted">All 208 clips are in the animation tab. Manual overrides are saved for this session.</div></div>`;
  }

  function renderCameras(state) {
    return `<div class="card"><b>JetJet camera modes</b>
      <div class="grid"><button data-camera="cockpit">Cockpit</button><button data-camera="follow">FollowCam</button><button data-camera="chase">ChaseCam</button></div>
      <p class="muted">GeoFS標準のCockpit / Follow / Chaseモードをそのまま使用します。独自の位置・姿勢・FOVは注入しません。</p>
      <p class="muted">FOV・frustum・ズーム・マウスホイール・GeoFS標準カメラハンドラーには変更を加えません。</p>
      <div class="muted">Current: ${esc(state.G.camera?.currentDefinition?.name || state.G.camera?.currentModeName || 'unknown')}</div>
    </div>`;
  }

  function renderCockpit(state) {
    const nodes = [...new Set(state.manifest.flatMap(a => allTargets(a)))].filter(n => /(PUSH|SWITCH|KNOB|LEVER|BRAKE|BUTTON|SELECT)/i.test(n));
    const q = state.search.toLowerCase();
    const filtered = nodes.filter(n => n.toLowerCase().includes(q));
    return `<div class="card"><b>Cockpit controls · ${filtered.length}</b>
      <input type="text" data-search placeholder="ノード名で検索" value="${esc(state.search)}">
      <div class="switches">${filtered.map(name=>`<div class="row"><label title="${esc(name)}">${esc(name)}</label><button data-node="${esc(name)}">操作</button></div>`).join('')}</div>
      <p class="muted">モデル内でヒットした実ノードだけ表示。物理連動のあるスロットル・フラップ・スポイラー・脚・リバースはGeoFSの入力へ接続。その他は専用クリップを切り替えます。外部システムを持たない表示スイッチは表示アニメーション操作です。</p>
    </div>`;
  }

  function renderAnimations(state) {
    const q = state.search.toLowerCase();
    const list = state.manifest.filter(a => `${a.index} ${a.name} ${allTargets(a).join(' ')}`.toLowerCase().includes(q));
    const rows = list.map(a => {
      const manual = state.manual.has(a.name);
      const phase = getPhase(state, a.name);
      const conflict = state.conflict.conflictByName.has(a.name);
      return `<div class="animrow"><div><b>${a.index}. ${esc(a.name)}</b><small>${a.channels} channels · ${a.durationSeconds.toFixed(3)}s · ${esc(allTargets(a).slice(0,3).join(', '))}${conflict?' · target conflict':''}</small><label class="muted"><input type="checkbox" data-manual="${esc(a.name)}" ${manual?'checked':''}> Manual override</label></div><input type="range" data-phase="${esc(a.name)}" min="0" max="1" step="0.001" value="${phase}"><button data-play="${esc(a.name)}">▶</button></div>`;
    }).join('');
    return `<div class="card"><b>All GLB animations · ${list.length}/${state.manifest.length}</b><input type="text" data-search placeholder="clip / node 検索" value="${esc(state.search)}"><div class="animlist">${rows}</div>
    <p class="muted">Auto＝飛行状態に連動する既知の機体クリップ。Manual overrideをオンにすると、そのクリップだけ自動連動を止め、スライダー／▶で指示どおりに操作します。最初から任意のスイッチ動作を自動再生する設定にはしていません。</p></div>`;
  }


  function rootClose(state) {
    if (!state?.panel) return;
    state.panel.remove();
    state.panel = null;
  }

  function renderPanel(state) {
    if (!state.panel?.isConnected) return;
    const content = state.panel.querySelector('#jetjet-content');
    const fn = {flight:renderFlight,cameras:renderCameras,cockpit:renderCockpit,animations:renderAnimations}[state.selectedTab] || renderFlight;
    content.innerHTML = fn(state);
    content.querySelectorAll('[data-ctrl=throttle]').forEach(el => el.addEventListener('input', () => writeThrottle(state, +el.value)));
    content.querySelectorAll('[data-ctrl=spoiler]').forEach(el => el.addEventListener('input', () => commandSpoiler(state, +el.value)));
    content.querySelectorAll('[data-ctrl=brake]').forEach(el => el.addEventListener('input', () => { const c=getControls(state.G); c.brakes=clamp(+el.value); }));
    content.querySelectorAll('[data-act]').forEach(el => el.addEventListener('click', () => {
      switch (el.dataset.act) {
        case 'flapDown': commandFlaps(state, state.flapStep - 1); break;
        case 'flapUp': commandFlaps(state, state.flapStep + 1); break;
        case 'gearUp': commandGear(state, false); break;
        case 'gearDown': commandGear(state, true); break;
        case 'reverse': commandReverse(state, state.reverser < 0.5); break;
        case 'parking': commandParkingBrake(state, !state.parkingBrake); break;
        case 'engine': commandEngine(state, !getControls(state.G)?.engine?.on); break;
        case 'autopilot': commandAutopilot(state, !getControls(state.G)?.autopilot?.on); break;
        case 'autoground': state.autoGroundSpoilers=!state.autoGroundSpoilers; if(!state.autoGroundSpoilers)commandSpoiler(state,0); refreshUi(state); break;
        case 'close': rootClose(state); break;
      }
    }));
    content.querySelectorAll('[data-camera]').forEach(el => el.addEventListener('click', () => {
      const key = el.dataset.camera;
      const ok = selectCamera(state, key);
      if (!ok) console.warn(`[JetJet] Camera mode unavailable: ${key}`);
    }));
    content.querySelectorAll('[data-search]').forEach(el => el.addEventListener('input', () => { state.search = el.value; const p=el.selectionStart; renderPanel(state); const ni=state.panel.querySelector('[data-search]'); ni?.focus(); ni?.setSelectionRange(p,p); }));
    content.querySelectorAll('[data-node]').forEach(el => el.addEventListener('click', () => actionForCockpitNode(state, el.dataset.node)));
    content.querySelectorAll('[data-manual]').forEach(el => el.addEventListener('change', () => {
      const name = el.dataset.manual;
      if (el.checked) state.manual.add(name); else state.manual.delete(name);
      if (!state.activeAnimations.has(name)) addClip(state, byName(state.manifest,name));
      refreshUi(state);
    }));
    content.querySelectorAll('[data-phase]').forEach(el => el.addEventListener('input', () => setPhase(state, el.dataset.phase, +el.value, true)));
    content.querySelectorAll('[data-play]').forEach(el => el.addEventListener('click', () => {
      const name = el.dataset.play; state.manual.add(name);
      const start = getPhase(state, name);
      state.phase.set(name, start >= 0.5 ? 0 : 0.999);
      refreshUi(state);
    }));
  }

  function refreshUi(state) {
    if (!state.panel?.isConnected || state.selectedTab !== 'flight') return;
    const v = state.liveValues || findFlightValues(state.G);
    const c = state.panel.querySelector('#jetjet-content');
    const put = (selector, text) => { const el=c?.querySelector(selector); if(el) el.textContent=text; };
    const putValue = (selector, value) => { const el=c?.querySelector(selector); if(el && document.activeElement!==el) el.value=String(value); };
    put('[data-readout=throttle]', `${Math.round(v.throttle*100)}%`);
    put('[data-readout=flaps]', `${state.flapStep}/3 · ${[0,10,20,30][state.flapStep]}°`);
    put('[data-readout=spoilers]', `${Math.round(v.spoiler*100)}%`);
    put('[data-readout=gear]', `${Math.round(v.gear*100)}%`);
    putValue('[data-ctrl=throttle]',v.throttle);
    putValue('[data-ctrl=spoiler]',v.spoiler);
    putValue('[data-ctrl=brake]',v.brake);
  }

  function setFrameCallback(state) {
    const api = state.G.api;
    if (typeof api.addFrameCallback === 'function') {
      state.frameCallbackId = api.addFrameCallback(() => frameUpdate(state));
      return true;
    }
    return false;
  }

  function removeFrameCallback(state) {
    const api = state.G.api;
    if (state.frameCallbackId != null && typeof api.removeFrameCallback === 'function') {
      try { api.removeFrameCallback(state.frameCallbackId); } catch (_) {}
    }
    state.frameCallbackId = null;
  }

  function restoreAero(state) {
    const defs = state.ac?.definition?.parts || [];
    for (const [name, saved] of Object.entries(state.originals.aero || {})) {
      const part = getPart(state.ac,name);
      const def = defs.find(p=>p.name===name);
      for (const obj of [part,def].filter(Boolean)) {
        obj.liftFactor = saved.lift; obj.dragFactor = saved.drag;
      }
    }
  }

  function stop(state) {
    if (!state || !state.active) return;
    state.active = false;
    removeFrameCallback(state);
    for (const timer of state.pendingTimers) clearTimeout(timer);
    state.pendingTimers.clear();
    const scene = getScene(state), canvas = scene?.canvas;
    if (canvas && state.clickHandler) canvas.removeEventListener('pointerdown', state.clickHandler, true);
    if (canvas && state.pointerMoveHandler) canvas.removeEventListener('pointermove', state.pointerMoveHandler, true);
    if (state.pointerUpHandler) window.removeEventListener('pointerup', state.pointerUpHandler, true);
    if (state.pointerCancelHandler) window.removeEventListener('pointercancel', state.pointerCancelHandler, true);
    restoreAero(state);
    try { if (state.panel) state.panel.remove(); } catch (_) {}
    // Native GeoFS camera mode array is never mutated by this controller.
    try { for (const animation of state.activeAnimations.values()) state.model?.activeAnimations?.remove(animation); } catch (_) {}
    state.activeAnimations.clear();
    if (window[KEY] === state) delete window[KEY];
    console.info('[JetJet v5.1] stopped and restored aerodynamic coefficient parts.');
  }

  async function loadCustomAircraft(G, assetBase, modelBase, definition) {
    const instance = G.aircraft.instance;
    if (typeof instance.parseRecord !== 'function' || typeof instance.init !== 'function') {
      throw new Error('GeoFS custom-aircraft parseRecord/init API is not available in this build.');
    }
    const modelUrl = new URL(MODEL_FILE, modelBase).href;
    const record = {
      id: CONFIG.id,
      name: CONFIG.name,
      fullPath: modelBase,
      isPremium: false,
      isCommunity: true,
      definition: utf8B64(JSON.stringify(definition)),
      multiplayerFiles: [modelUrl, modelUrl]
    };
    const parsed = instance.parseRecord(JSON.stringify(record));
    const coords = typeof instance.getCurrentCoordinates === 'function' ? instance.getCurrentCoordinates() : undefined;
    if (typeof instance.unloadAircraft === 'function') instance.unloadAircraft();
    instance.aircraftRecord = record;
    instance.id = CONFIG.id;
    instance.fullPath = modelBase;
    const result = instance.init(parsed, coords);
    if (result && typeof result.then === 'function') await result;
    return instance;
  }

  async function start(assetBaseUrl, modelBaseUrl) {
    stopPrevious();
    const G = await waitForGeoFS();
    const base = normalizeBaseUrl(assetBaseUrl || window.__JETJET_ASSET_BASE__ || DEFAULT_ASSET_BASE);
    const modelBase = normalizeBaseUrl(modelBaseUrl || window.__JETJET_MODEL_BASE__ || base);
    const [manifest, def, physics, nodes, controlMap] = await Promise.all([
      fetchJson(new URL(MANIFEST_URL, base)),
      fetchJson(new URL(DEF_URL, base)),
      fetchJson(new URL(PHYSICS_URL, base)),
      fetchJson(new URL(NODES_URL, base)),
      fetchJson(new URL(CONTROL_MAP_URL, base))
    ]);
    if (!Array.isArray(def) || def.length !== 1) throw new Error('aircraft.json must be a one-element DefinitionBase array.');
    const state = createRuntime(G, manifest, physics, nodes, controlMap);
    window[KEY] = state;
    await loadCustomAircraft(G, base, modelBase, def);
    // Wait for addParts -> Cesium Model load and readyPromise.
    const started = Date.now();
    let model;
    while (!(model = findCesiumModel(state.ac))) {
      if (Date.now() - started > 45000) throw new Error('JetJet root GLB did not load. Check the hosted jetjet.glb URL and aircraft.json root part.');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await attachAnimations(state);
    installCockpitPicking(state);
    if (!setFrameCallback(state)) throw new Error('geofs.api.addFrameCallback is not available.');
    buildPanel(state);
    state.status.errors = state.status.errors.slice(0, 20);
    console.info('[JetJet v5.1] loaded GLB-derived aircraft definition', state.status, physics);
    return state;
  }

  window.JETJET_CITATION_LONGITUDE = {
    version: '5.1.0',
    start,
    stop: () => stop(window[KEY]),
    status: () => {
      const s = window[KEY];
      return s ? { active:s.active, modelReady:s.status.modelReady, clips:s.status.clipCount,
        manual:[...s.manual], animations:s.manifest.length, modelNodes:s.status.nodes, collisionPoints:s.ac?.definition?.parts?.find(p=>p.name==='FuselageFrame')?.collisionPoints,
        wheelParts:s.ac?.definition?.parts?.filter(p=>p.name?.startsWith('GearWheel_')).map(p=>p.node), aero:s.lastAero, currentCamera:s.G.camera?.currentDefinition?.name, errors:s.status.errors } : {active:false};
    },
    setAnimation: (name, phase) => { const s=window[KEY]; return s ? setPhase(s,name,phase,true) : false; },
    setManual: (name, enabled=true) => { const s=window[KEY]; if(!s)return false; enabled?s.manual.add(name):s.manual.delete(name); return true; },
    setThrottle: value => { const s=window[KEY]; if(s)writeThrottle(s,value); },
    setFlaps: step => { const s=window[KEY]; if(s)commandFlaps(s,step); },
    setSpoiler: value => { const s=window[KEY]; if(s)commandSpoiler(s,value); },
    setGear: down => { const s=window[KEY]; if(s)commandGear(s,!!down); },
    setEngine: on => { const s=window[KEY]; if(s)commandEngine(s,!!on); },
    setAutopilot: on => { const s=window[KEY]; if(s)commandAutopilot(s,!!on); },
    setAutoGroundSpoilers: on => { const s=window[KEY]; if(s)s.autoGroundSpoilers=!!on; },
    setCamera: mode => { const s=window[KEY]; return s?selectCamera(s,mode):false; }
  };

  // Quiet auto-start with non-modal status reporting.
  function setLoaderStatus(message, isError = false) {
    let el = document.getElementById('jetjet-loader-status-v51');
    if (!el) {
      el = document.createElement('div');
      el.id = 'jetjet-loader-status-v51';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;z-index:999999;right:12px;top:42px;max-width:76vw;padding:6px 9px;border-radius:6px;background:rgba(18,28,38,.88);color:#eaf4fb;border:1px solid rgba(150,190,220,.42);font:600 11px system-ui;pointer-events:none;';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.style.borderColor = isError ? 'rgba(220,110,110,.85)' : 'rgba(150,190,220,.42)';
    el.style.color = isError ? '#ffd8d8' : '#eaf4fb';
    return el;
  }

  async function bootJetJet() {
    setLoaderStatus('JETJET · GeoFS待機中');
    try {
      await waitForGeoFS();
      setLoaderStatus('JETJET · 読み込み中');
      const state = await start(window.__JETJET_ASSET_BASE__ || DEFAULT_ASSET_BASE,
        window.__JETJET_MODEL_BASE__ || window.__JETJET_ASSET_BASE__ || DEFAULT_ASSET_BASE);
      const badge = document.getElementById('jetjet-loader-status-v51');
      if (badge) badge.remove();
      console.info('[JetJet v5.1] loaded', state.status);
    } catch (error) {
      console.error('[JetJet v5.1] load failed:', error);
      setLoaderStatus('JETJET · 読み込み失敗（詳細はConsole）', true);
      const state = window[KEY];
      if (state) stop(state);
    }
  }

  bootJetJet();
})();

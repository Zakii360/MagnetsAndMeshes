import * as THREE from "three";

export const MU0 = 4 * Math.PI * 1e-7;
const COULOMB_MAGNETIC = MU0 / (4 * Math.PI);
const GAUSS_NODES = [-0.8611363116, -0.3399810436, 0.3399810436, 0.8611363116];
const GAUSS_WEIGHTS = [0.3478548451, 0.6521451549, 0.6521451549, 0.3478548451];
const LOCAL_X = new THREE.Vector3(1, 0, 0);
const TMP = new THREE.Vector3();
const TMP2 = new THREE.Vector3();

function bodyPose(item) {
  const t = item.body.translation();
  const r = item.body.rotation();
  return {
    position: new THREE.Vector3(t.x, t.y, t.z),
    rotation: new THREE.Quaternion(r.x, r.y, r.z, r.w)
  };
}

function quadratureFace(item, side, pose) {
  const size = item.size;
  const magnetization = item.remanence / MU0;
  const halfY = size.y * 0.5;
  const halfZ = size.z * 0.5;
  const totalAreaScale = halfY * halfZ;
  const points = [];
  const normalLocal = new THREE.Vector3(side, 0, 0);
  const normalWorld = normalLocal.applyQuaternion(pose.rotation).normalize();

  for (let iy = 0; iy < 4; iy++) {
    for (let iz = 0; iz < 4; iz++) {
      const local = new THREE.Vector3(
        side * size.x * 0.5,
        GAUSS_NODES[iy] * halfY,
        GAUSS_NODES[iz] * halfZ
      );
      local.applyQuaternion(pose.rotation).add(pose.position);
      const weight = GAUSS_WEIGHTS[iy] * GAUSS_WEIGHTS[iz];
      const charge = side * magnetization * totalAreaScale * weight;
      points.push({
        position: local,
        charge,
        normal: normalWorld.clone(),
        owner: item
      });
    }
  }
  return points;
}

export function collectMagneticSources(items) {
  const magnets = items.filter((item) => item.kind === "magnet" && item.body && item.body.isEnabled());
  const sources = [];
  for (const item of magnets) {
    const pose = bodyPose(item);
    sources.push(...quadratureFace(item, -1, pose));
    sources.push(...quadratureFace(item, 1, pose));
  }
  return sources;
}

export function magneticFieldAt(point, sources, softening = 0.004) {
  let bx = 0;
  let by = 0;
  let bz = 0;
  const soft2 = softening * softening;

  for (const sample of sources) {
    const dx = point.x - sample.position.x;
    const dy = point.y - sample.position.y;
    const dz = point.z - sample.position.z;
    const r2 = dx * dx + dy * dy + dz * dz + soft2;
    const inverseR3 = 1 / (r2 * Math.sqrt(r2));
    const scale = COULOMB_MAGNETIC * sample.charge * inverseR3;
    bx += dx * scale;
    by += dy * scale;
    bz += dz * scale;
  }
  return new THREE.Vector3(bx, by, bz);
}

function addForceAndTorque(item, force, torque) {
  if (!item.body || !item.body.isDynamic()) return;
  item.body.addForce({ x: force.x, y: force.y, z: force.z }, true);
  item.body.addTorque({ x: torque.x, y: torque.y, z: torque.z }, true);
  item.lastForce.copy(force);
}

export function applyMagneticForces(items) {
  const magnets = items.filter((item) => item.kind === "magnet" && item.body && item.body.isEnabled());
  const sources = collectMagneticSources(magnets);
  const stats = new Map();

  for (const item of items) {
    if (item.kind === "magnet" || item.kind === "steel") {
      item.lastForce.set(0, 0, 0);
      item.lastTorque.set(0, 0, 0);
    }
  }

  for (let i = 0; i < magnets.length; i++) {
    for (let j = i + 1; j < magnets.length; j++) {
      const a = magnets[i];
      const b = magnets[j];
      const aDynamic = a.body.isDynamic();
      const bDynamic = b.body.isDynamic();
      if (!aDynamic && !bDynamic) continue;
      const aSamples = sources.filter((sample) => sample.owner === a);
      const bSamples = sources.filter((sample) => sample.owner === b);
      const ca = bodyPose(a).position;
      const cb = bodyPose(b).position;
      const forceA = new THREE.Vector3();
      const torqueA = new THREE.Vector3();
      const torqueB = new THREE.Vector3();
      const soften = Math.max(0.0025, Math.min(a.size.y, a.size.z, b.size.y, b.size.z) / 18);
      const soft2 = soften * soften;

      for (const pa of aSamples) {
        for (const pb of bSamples) {
          const rx = pa.position.x - pb.position.x;
          const ry = pa.position.y - pb.position.y;
          const rz = pa.position.z - pb.position.z;
          const r2 = rx * rx + ry * ry + rz * rz + soft2;
          const scale = COULOMB_MAGNETIC * pa.charge * pb.charge / (r2 * Math.sqrt(r2));
          const fx = rx * scale;
          const fy = ry * scale;
          const fz = rz * scale;

          forceA.x += fx;
          forceA.y += fy;
          forceA.z += fz;

          TMP.set(
            pa.position.x - ca.x,
            pa.position.y - ca.y,
            pa.position.z - ca.z
          );
          TMP2.set(fx, fy, fz);
          torqueA.add(TMP.clone().cross(TMP2));

          TMP.set(
            pb.position.x - cb.x,
            pb.position.y - cb.y,
            pb.position.z - cb.z
          );
          TMP2.set(-fx, -fy, -fz);
          torqueB.add(TMP.clone().cross(TMP2));
        }
      }

      if (aDynamic) {
        a.body.addForce({ x: forceA.x, y: forceA.y, z: forceA.z }, true);
        a.body.addTorque({ x: torqueA.x, y: torqueA.y, z: torqueA.z }, true);
        a.lastForce.add(forceA);
        a.lastTorque.add(torqueA);
      }
      if (bDynamic) {
        b.body.addForce({ x: -forceA.x, y: -forceA.y, z: -forceA.z }, true);
        b.body.addTorque({ x: torqueB.x, y: torqueB.y, z: torqueB.z }, true);
        b.lastForce.sub(forceA);
        b.lastTorque.add(torqueB);
      }
      stats.set(a.id + ":" + b.id, { force: forceA.length(), torqueA: torqueA.length(), torqueB: torqueB.length() });
    }
  }

  for (const steel of items.filter((item) => item.kind === "steel" && item.body && item.body.isDynamic())) {
    const center = bodyPose(steel).position;
    const b0 = magneticFieldAt(center, sources);
    const magnitude = b0.length();
    if (magnitude < 1e-8) continue;

    const eps = 0.008;
    const gradientMagnitude = new THREE.Vector3();
    const gradientSquared = new THREE.Vector3();
    for (let axis = 0; axis < 3; axis++) {
      const offset = new THREE.Vector3();
      offset.setComponent(axis, eps);
      const plusField = magneticFieldAt(center.clone().add(offset), sources);
      const minusField = magneticFieldAt(center.clone().sub(offset), sources);
      gradientMagnitude.setComponent(axis, (plusField.length() - minusField.length()) / (2 * eps));
      gradientSquared.setComponent(axis, (plusField.lengthSq() - minusField.lengthSq()) / (2 * eps));
    }

    const volume = steel.materialVolume || (4 / 3) * Math.PI * Math.pow(steel.radius || 0.045, 3);
    const chi = Math.max(0, steel.susceptibility || 50);
    const saturation = Math.max(1, steel.saturation || 1.6e6);
    const saturationField = MU0 * saturation / Math.max(chi, 1e-5);
    const isSaturated = magnitude >= saturationField;
    const force = isSaturated
      ? gradientMagnitude.clone().multiplyScalar(volume * saturation)
      : gradientSquared.clone().multiplyScalar(volume * chi / (2 * MU0));

    steel.body.addForce({ x: force.x, y: force.y, z: force.z }, true);
    steel.lastForce.copy(force);

    // The steel's induced magnetization also exerts an equal and opposite reaction
    // on each source magnet. The finite-difference energy derivative includes its
    // share of the translational force and the torque caused by rotating its pole faces.
    for (const magnet of magnets) {
      const magnetSamples = sources.filter((sample) => sample.owner === magnet);
      if (magnetSamples.length === 0) continue;

      const reaction = new THREE.Vector3();
      const responseScale = isSaturated ? volume * saturation : volume * chi / MU0;
      const fieldDirection = b0.clone().normalize();

      for (let axis = 0; axis < 3; axis++) {
        const offset = new THREE.Vector3();
        offset.setComponent(axis, eps);
        const plus = magneticFieldAt(center.clone().add(offset), magnetSamples);
        const minus = magneticFieldAt(center.clone().sub(offset), magnetSamples);
        const derivative = plus.sub(minus).multiplyScalar(1 / (2 * eps));
        reaction.setComponent(axis, responseScale * (isSaturated ? fieldDirection : b0).dot(derivative));
      }

      if (!magnet.body.isDynamic()) continue;
      magnet.body.addForce({ x: -reaction.x, y: -reaction.y, z: -reaction.z }, true);
      magnet.lastForce.sub(reaction);

      const pose = bodyPose(magnet);
      const otherSources = sources.filter((sample) => sample.owner !== magnet);
      const torque = new THREE.Vector3();
      const energyScale = isSaturated ? volume * saturation : volume * chi / (2 * MU0);
      const axes = [
        new THREE.Vector3(1, 0, 0),
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, 1)
      ];
      const angleStep = 0.001;

      for (let axis = 0; axis < 3; axis++) {
        const rotationAxis = axes[axis];
        const plusRotation = new THREE.Quaternion()
          .setFromAxisAngle(rotationAxis, angleStep)
          .multiply(pose.rotation);
        const minusRotation = new THREE.Quaternion()
          .setFromAxisAngle(rotationAxis, -angleStep)
          .multiply(pose.rotation);
        const plusPose = { position: pose.position, rotation: plusRotation };
        const minusPose = { position: pose.position, rotation: minusRotation };
        const plusSources = [
          ...otherSources,
          ...quadratureFace(magnet, -1, plusPose),
          ...quadratureFace(magnet, 1, plusPose)
        ];
        const minusSources = [
          ...otherSources,
          ...quadratureFace(magnet, -1, minusPose),
          ...quadratureFace(magnet, 1, minusPose)
        ];
        const plusField = magneticFieldAt(center, plusSources);
        const minusField = magneticFieldAt(center, minusSources);
        const derivative = isSaturated
          ? (plusField.length() - minusField.length()) / (2 * angleStep)
          : (plusField.lengthSq() - minusField.lengthSq()) / (2 * angleStep);
        torque.setComponent(axis, energyScale * derivative);
      }

      magnet.body.addTorque({ x: torque.x, y: torque.y, z: torque.z }, true);
      magnet.lastTorque.add(torque);
    }
  }

  return { sources, stats };
}

export function traceFieldLines(sources, maxLines = 18) {
  const positive = sources.filter((sample) => sample.charge > 0);
  const negative = sources.filter((sample) => sample.charge < 0);
  const result = [];
  if (!positive.length || !negative.length) return result;

  const stride = Math.max(1, Math.floor(positive.length / maxLines));
  for (let seedIndex = 0; seedIndex < positive.length; seedIndex += stride) {
    const seed = positive[seedIndex];
    let point = seed.position.clone().addScaledVector(seed.normal, 0.009);
    const path = [point.clone()];

    for (let step = 0; step < 220; step++) {
      const field = magneticFieldAt(point, sources);
      if (field.lengthSq() < 1e-16) break;
      field.normalize();
      const stepLength = 0.012;
      const midpoint = point.clone().addScaledVector(field, stepLength * 0.5);
      const middleField = magneticFieldAt(midpoint, sources);
      if (middleField.lengthSq() < 1e-16) break;
      point = point.clone().addScaledVector(middleField.normalize(), stepLength);
      path.push(point.clone());

      let reachedSouth = false;
      for (const end of negative) {
        if (point.distanceToSquared(end.position) < 0.0009) {
          reachedSouth = true;
          break;
        }
      }
      if (reachedSouth || point.length() > 12) break;
    }

    if (path.length > 5) result.push(path);
  }
  return result;
}

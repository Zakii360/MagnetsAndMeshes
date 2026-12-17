import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import RAPIER from "rapier";
import { applyMagneticForces, collectMagneticSources, traceFieldLines, MU0 } from "./physics/magnetics.js";
import { SoftBody } from "./physics/softbody.js";

const FIXED_DT = 1 / 120;
const COULOMB_K = 8.9875517923e9;
const $ = (id) => document.getElementById(id);
const viewport = $("viewport");

let RAPIER_READY = false;
let world = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let groundBody = null;
let playing = true;
let oneStep = false;
let simulationTime = 0;
let stepNumber = 0;
let accumulator = 0;
let lastFrame = 0;
let frameCounter = 0;
let fpsTimer = 0;
let speed = 1;
let gravityMagnitude = 9.81;
let solverIterations = 8;
let airResistance = false;
let selected = null;
let springMode = false;
let springFirst = null;
let currentPreset = "magnet";
let gridVisible = true;
let fieldLinesVisible = true;
let forceVectorsVisible = false;
let fieldRefresh = 0;
let fieldSources = [];
let dragState = null;
let nextObjectId = 1;

const items = [];
const softBodies = [];
const springs = [];
const sceneRoot = new THREE.Group();
const fieldRoot = new THREE.Group();
const vectorRoot = new THREE.Group();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const scratch = new THREE.Vector3();
const scratch2 = new THREE.Vector3();

function setStatus(message, kind = "ready") {
  $("status-text").textContent = message;
  $("status-indicator").className = "status-indicator" + (kind === "paused" ? " paused" : kind === "error" ? " error" : "");
}

function makeMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness === undefined ? 0.72 : options.roughness,
    metalness: options.metalness === undefined ? 0.04 : options.metalness
  });
}

function initRenderer() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x151a1f);
  scene.fog = new THREE.Fog(0x151a1f, 12, 26);

  camera = new THREE.PerspectiveCamera(42, 1, 0.01, 80);
  camera.position.set(3.7, 3.1, 4.9);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  viewport.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.65, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = 1.3;
  controls.maxDistance = 18;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.update();

  scene.add(new THREE.HemisphereLight(0xe5edf0, 0x323b40, 1.45));
  const key = new THREE.DirectionalLight(0xfff7e9, 2.4);
  key.position.set(4, 8, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -8;
  key.shadow.camera.right = 8;
  key.shadow.camera.top = 8;
  key.shadow.camera.bottom = -8;
  key.shadow.bias = -0.0001;
  scene.add(key);

  const fill = new THREE.DirectionalLight(0x9bb8cd, 0.65);
  fill.position.set(-5, 3, -4);
  scene.add(fill);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshStandardMaterial({ color: 0x20272c, roughness: 0.94, metalness: 0 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.006;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(20, 80, 0x48565b, 0x303b40);
  grid.position.y = 0.002;
  grid.material.transparent = true;
  grid.material.opacity = 0.55;
  grid.name = "world-grid";
  scene.add(grid);

  scene.add(sceneRoot, fieldRoot, vectorRoot);
  resizeRenderer();
  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  renderer.domElement.addEventListener("pointerleave", onPointerUp);
  window.addEventListener("resize", resizeRenderer);
}

function resizeRenderer() {
  if (!renderer || !camera) return;
  const rect = viewport.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function createWorld() {
  world = new RAPIER.World({ x: 0, y: -gravityMagnitude, z: 0 });
  world.timestep = FIXED_DT;
  world.integrationParameters.numSolverIterations = solverIterations;
  const groundDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.1, 0);
  groundBody = world.createRigidBody(groundDesc);
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(10, 0.1, 10).setFriction(0.8).setRestitution(0.04),
    groundBody
  );
}

function updateWorldSettings() {
  if (!world) return;
  world.gravity = { x: 0, y: -gravityMagnitude, z: 0 };
  world.integrationParameters.numSolverIterations = solverIterations;
  for (const item of items) {
    if (!item.body) continue;
    item.body.setLinearDamping(airResistance ? 0.035 : 0);
    item.body.setAngularDamping(airResistance ? 0.055 : 0);
    item.body.wakeUp();
  }
}

function bodyDescriptor(position, rotation = null) {
  let desc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(position.x, position.y, position.z)
    .setCanSleep(true)
    .setCcdEnabled(true)
    .setAdditionalSolverIterations(2)
    .setLinearDamping(airResistance ? 0.035 : 0)
    .setAngularDamping(airResistance ? 0.055 : 0);
  if (rotation) desc = desc.setRotation({ x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w });
  return desc;
}

function newItem(kind, name, mesh, body, properties = {}) {
  const item = {
    id: nextObjectId++,
    kind,
    name: name || kind,
    mesh,
    body,
    size: properties.size || new THREE.Vector3(0.2, 0.2, 0.2),
    radius: properties.radius || 0,
    remanence: properties.remanence === undefined ? 1.2 : properties.remanence,
    density: properties.density || 650,
    charge: properties.charge || 0,
    susceptibility: properties.susceptibility || 50,
    saturation: properties.saturation || 1.6e6,
    materialVolume: properties.materialVolume || 0,
    collider: properties.collider || null,
    lastForce: new THREE.Vector3(),
    lastTorque: new THREE.Vector3(),
    baseColor: properties.baseColor || 0x81928c,
    physicalMass: body ? body.mass() : 0,
    imported: !!properties.imported,
    initial: null
  };
  if (mesh) {
    mesh.userData.item = item;
    mesh.traverse((child) => { child.userData.item = item; });
    sceneRoot.add(mesh);
  }
  if (body) {
    const p = body.translation();
    const r = body.rotation();
    item.initial = {
      position: new THREE.Vector3(p.x, p.y, p.z),
      rotation: new THREE.Quaternion(r.x, r.y, r.z, r.w)
    };
  }
  items.push(item);
  updateSceneList();
  updateObjectCount();
  return item;
}

function createMagnet(position = new THREE.Vector3(0, 0.6, 0), options = {}) {
  const size = options.size || new THREE.Vector3(0.24, 0.04, 0.04);
  const density = options.density || 7500;
  const remanence = options.remanence === undefined ? 1.2 : options.remanence;
  const rotation = options.rotation || new THREE.Quaternion();
  const body = world.createRigidBody(bodyDescriptor(position, rotation));
  const collider = RAPIER.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2)
    .setDensity(density)
    .setFriction(0.62)
    .setRestitution(0.08);
  world.createCollider(collider, body);

  const group = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), makeMaterial(0x343d43, { metalness: 0.36, roughness: 0.45 }));
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  const halfLength = size.x * 0.5;
  const poleGeometry = new THREE.BoxGeometry(size.x * 0.5, size.y * 0.985, size.z * 0.985);
  const south = new THREE.Mesh(poleGeometry, makeMaterial(0x648bb9, { metalness: 0.22, roughness: 0.48 }));
  south.position.x = -size.x * 0.25;
  south.castShadow = true;
  const north = new THREE.Mesh(poleGeometry, makeMaterial(0xb96165, { metalness: 0.2, roughness: 0.48 }));
  north.position.x = size.x * 0.25;
  north.castShadow = true;
  group.add(south, north);

  const label = (text, color, x) => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.font = "bold 40px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 64, 32);
    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
    sprite.scale.set(size.y * 0.72, size.y * 0.36, 1);
    sprite.position.set(x, size.y * 0.53, 0);
    group.add(sprite);
  };
  label("S", "#edf5fb", -size.x * 0.25);
  label("N", "#fff1ef", size.x * 0.25);

  const item = newItem("magnet", options.name || "Permanent magnet", group, body, {
    size, density, remanence, collider, baseColor: 0xb96165,
    materialVolume: size.x * size.y * size.z
  });
  return item;
}

function createBox(position = new THREE.Vector3(0, 0.85, 0), options = {}) {
  const size = options.size || new THREE.Vector3(0.25, 0.25, 0.25);
  const density = options.density || 650;
  const body = world.createRigidBody(bodyDescriptor(position, options.rotation));
  const collider = RAPIER.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2)
    .setDensity(density)
    .setFriction(0.72)
    .setRestitution(0.12);
  world.createCollider(collider, body);
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size.x, size.y, size.z),
    makeMaterial(options.color || 0x82968c, { roughness: 0.68 })
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return newItem("box", options.name || "Rigid box", mesh, body, {
    size, density, collider, baseColor: options.color || 0x82968c
  });
}

function createSphere(position = new THREE.Vector3(0, 0.9, 0), options = {}) {
  const radius = options.radius || 0.07;
  const density = options.density || 1400;
  const body = world.createRigidBody(bodyDescriptor(position));
  const collider = RAPIER.ColliderDesc.ball(radius)
    .setDensity(density)
    .setFriction(0.55)
    .setRestitution(options.restitution === undefined ? 0.28 : options.restitution);
  world.createCollider(collider, body);
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 32, 20),
    makeMaterial(options.color || 0x7b9a8c, { roughness: 0.38, metalness: 0.08 })
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return newItem(options.kind || "sphere", options.name || "Rigid sphere", mesh, body, {
    radius, density, size: new THREE.Vector3(radius * 2, radius * 2, radius * 2),
    collider, baseColor: options.color || 0x7b9a8c,
    susceptibility: options.susceptibility || 50,
    materialVolume: options.kind === "steel" ? (4 / 3) * Math.PI * radius ** 3 : 0
  });
}

function createSteel(position = new THREE.Vector3(0, 0.8, 0)) {
  return createSphere(position, {
    kind: "steel",
    name: "Soft steel sphere",
    radius: 0.045,
    density: 7800,
    color: 0x9da7ab,
    susceptibility: 50
  });
}

function createCharge(position = new THREE.Vector3(0, 0.9, 0), charge = 1e-6) {
  const positive = charge >= 0;
  const item = createSphere(position, {
    kind: "charge",
    name: positive ? "Positive charge" : "Negative charge",
    radius: 0.065,
    density: 950,
    color: positive ? 0xc38c51 : 0x668fc0,
    restitution: 0.25
  });
  item.charge = charge;
  return item;
}

function createSoftMesh(position = new THREE.Vector3(0, 1.05, 0), options = {}) {
  const soft = new SoftBody(sceneRoot, {
    position,
    size: options.size || 0.62,
    mass: options.mass || 0.9,
    resolution: 3
  });
  const item = {
    id: nextObjectId++,
    kind: "soft",
    name: "Deformable mesh",
    mesh: soft.mesh,
    body: null,
    soft,
    size: new THREE.Vector3(soft.size, soft.size, soft.size),
    lastForce: new THREE.Vector3(),
    lastTorque: new THREE.Vector3(),
    initial: { position: position.clone() }
  };
  soft.mesh.userData.item = item;
  soft.mesh.traverse((child) => { child.userData.item = item; });
  items.push(item);
  softBodies.push(soft);
  updateSceneList();
  updateObjectCount();
  return item;
}

function createSpring(a, b) {
  if (!a || !b || a === b || !a.body || !b.body) {
    setStatus("Select two rigid bodies before creating a spring", "error");
    return;
  }
  const pa = a.body.translation();
  const pb = b.body.translation();
  const restLength = Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(pa.x, pa.y, pa.z),
    new THREE.Vector3(pb.x, pb.y, pb.z)
  ]);
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xc9ad77, transparent: true, opacity: 0.9 }));
  sceneRoot.add(line);
  springs.push({
    id: nextObjectId++,
    a, b,
    restLength,
    stiffness: 36,
    damping: 1.8,
    line
  });
  setStatus("Spring added. Select it by selecting either endpoint.");
}

function updateSprings(dt) {
  for (const spring of springs) {
    const pa = spring.a.body.translation();
    const pb = spring.b.body.translation();
    const delta = new THREE.Vector3(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
    const distance = delta.length();
    if (distance < 1e-6) continue;
    const direction = delta.multiplyScalar(1 / distance);
    const va = spring.a.body.linvel();
    const vb = spring.b.body.linvel();
    const relativeSpeed = (vb.x - va.x) * direction.x + (vb.y - va.y) * direction.y + (vb.z - va.z) * direction.z;
    const magnitude = spring.stiffness * (distance - spring.restLength) + spring.damping * relativeSpeed;
    const force = direction.multiplyScalar(magnitude);
    spring.a.body.addForce({ x: force.x, y: force.y, z: force.z }, true);
    spring.b.body.addForce({ x: -force.x, y: -force.y, z: -force.z }, true);

    const array = spring.line.geometry.attributes.position.array;
    array[0] = pa.x; array[1] = pa.y; array[2] = pa.z;
    array[3] = pb.x; array[4] = pb.y; array[5] = pb.z;
    spring.line.geometry.attributes.position.needsUpdate = true;
    spring.line.geometry.computeBoundingSphere();
  }
}

function applyChargeForces() {
  const charged = items.filter((item) => item.body && item.body.bodyType() === RAPIER.RigidBodyType.Dynamic && item.kind === "charge" && item.charge !== 0);
  for (let i = 0; i < charged.length; i++) {
    for (let j = i + 1; j < charged.length; j++) {
      const a = charged[i];
      const b = charged[j];
      const pa = a.body.translation();
      const pb = b.body.translation();
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      const dz = pa.z - pb.z;
      const r2 = dx * dx + dy * dy + dz * dz + 0.004 * 0.004;
      const scale = COULOMB_K * a.charge * b.charge / (r2 * Math.sqrt(r2));
      const force = { x: dx * scale, y: dy * scale, z: dz * scale };
      a.body.addForce(force, true);
      b.body.addForce({ x: -force.x, y: -force.y, z: -force.z }, true);
      a.lastForce.add(new THREE.Vector3(force.x, force.y, force.z));
      b.lastForce.sub(new THREE.Vector3(force.x, force.y, force.z));
    }
  }
}

function simulationStep() {
  for (const item of items) {
    item.lastForce.set(0, 0, 0);
    item.lastTorque.set(0, 0, 0);
    if (item.body && item.body.bodyType() === RAPIER.RigidBodyType.Dynamic) {
      item.body.resetForces(true);
      item.body.resetTorques(true);
    }
  }

  applyMagneticForces(items);
  applyChargeForces();
  updateSprings(FIXED_DT);
  world.timestep = FIXED_DT;
  world.step();

  for (const soft of softBodies) soft.step(FIXED_DT, gravityMagnitude);
  simulationTime += FIXED_DT;
  stepNumber++;
  fieldRefresh += FIXED_DT;
}

function syncRenderables() {
  for (const item of items) {
    if (!item.body || !item.mesh) continue;
    const p = item.body.translation();
    const r = item.body.rotation();
    item.mesh.position.set(p.x, p.y, p.z);
    item.mesh.quaternion.set(r.x, r.y, r.z, r.w);
  }
}

function clearGroup(group) {
  while (group.children.length) {
    const child = group.children[group.children.length - 1];
    group.remove(child);
    child.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material.dispose();
      }
    });
  }
}

function refreshFieldLines(force = false) {
  if (!fieldLinesVisible) {
    clearGroup(fieldRoot);
    return;
  }
  if (!force && fieldRefresh < 0.12) return;
  fieldRefresh = 0;
  clearGroup(fieldRoot);

  const magnets = items.filter((item) => item.kind === "magnet" && item.body);
  if (!magnets.length) return;
  fieldSources = collectMagneticSources(magnets);
  const paths = traceFieldLines(fieldSources, Math.min(24, magnets.length * 12));
  for (const path of paths) {
    const geometry = new THREE.BufferGeometry().setFromPoints(path);
    const line = new THREE.Line(
      geometry,
      new THREE.LineBasicMaterial({ color: 0x8eb6d5, transparent: true, opacity: 0.44 })
    );
    fieldRoot.add(line);
  }
}

function refreshForceVectors() {
  clearGroup(vectorRoot);
  if (!forceVectorsVisible) return;
  for (const item of items) {
    if (!item.body || item.lastForce.length() < 0.05) continue;
    const p = item.body.translation();
    const origin = new THREE.Vector3(p.x, p.y, p.z);
    const direction = item.lastForce.clone().normalize();
    const length = Math.min(1.1, 0.12 + Math.log10(1 + item.lastForce.length()) * 0.3);
    const arrow = new THREE.ArrowHelper(direction, origin, length, 0xd9c28f, 0.08, 0.05);
    vectorRoot.add(arrow);
  }
}

function updateReadout() {
  $("timeline-time").textContent = simulationTime.toFixed(3) + " s";
  $("step-count").textContent = stepNumber.toLocaleString();
  $("scene-readout").innerHTML = items.length + " bodies <span>·</span> " + simulationTime.toFixed(3) + " s";
  $("object-count").textContent = String(items.length);
  $("timeline-progress").style.width = (simulationTime % 10) * 10 + "%";
}

function updateObjectCount() {
  $("object-count").textContent = String(items.length);
}

function updateSceneList() {
  const list = $("scene-list");
  list.innerHTML = "";
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "property-note";
    empty.textContent = "No objects in this scene.";
    list.appendChild(empty);
    return;
  }
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "scene-item" + (selected === item ? " selected" : "");
    const dot = document.createElement("span");
    dot.className = "scene-dot " + item.kind;
    const name = document.createElement("span");
    name.className = "scene-name";
    name.textContent = item.name;
    const kind = document.createElement("span");
    kind.className = "scene-kind";
    kind.textContent = item.kind;
    button.append(dot, name, kind);
    button.addEventListener("click", () => selectItem(item));
    list.appendChild(button);
  }
}

function selectItem(item) {
  selected = item || null;
  if (springMode && item && item.body) {
    if (!springFirst) {
      springFirst = item;
      setStatus("First endpoint selected. Choose another rigid body.");
      updateSceneList();
      renderInspector();
      return;
    }
    if (springFirst !== item) {
      createSpring(springFirst, item);
      springMode = false;
      springFirst = null;
      $("spring-button").classList.remove("active");
      selectItem(item);
      return;
    }
  }
  updateSceneList();
  renderInspector();
}

function renderInspector() {
  const title = $("inspector-title");
  const content = $("inspector-content");
  const remove = $("delete-selected");
  if (!selected) {
    title.textContent = "World settings";
    remove.disabled = true;
    content.innerHTML = '<div class="empty-inspector"><div class="empty-inspector-symbol">◎</div><b>No object selected</b><span>Select a body in the viewport or scene list to inspect its physical properties.</span></div>';
    $("model-note").textContent = "Rigid bodies use SI units. Contact forces are solved by Rapier. Magnetic field calculations assume uniform magnetization in air.";
    return;
  }

  const item = selected;
  title.textContent = item.name;
  remove.disabled = false;
  const position = item.body ? item.body.translation() : { x: item.soft.nodes[13].position.x, y: item.soft.nodes[13].position.y, z: item.soft.nodes[13].position.z };
  let mass = item.body ? (item.body.isDynamic() ? item.body.mass() : item.physicalMass) : item.soft.mass;
  let html = "";
  html += '<div class="inspector-group"><div class="inspector-group-title">PHYSICAL MODEL</div>';
  html += propertyValue("Type", item.kind === "magnet" ? "Permanent magnet" : item.kind === "steel" ? "Soft steel" : item.kind === "soft" ? "XPBD mesh" : item.kind === "charge" ? "Point charge" : item.kind === "mesh" ? "Convex mesh" : "Rigid body");
  if (item.body) {
    const mobility = item.body.bodyType() === RAPIER.RigidBodyType.Dynamic ? "dynamic" : "fixed";
    html += '<div class="property-row"><label for="prop-mobility">Mobility</label><select id="prop-mobility" data-property="mobility"><option value="dynamic"' + (mobility === "dynamic" ? " selected" : "") + '>Dynamic</option><option value="fixed"' + (mobility === "fixed" ? " selected" : "") + '>Fixed</option></select></div>';
  }
  html += propertyValue("Mass", Number(mass).toFixed(4) + " kg");
  html += propertyValue("Position X", position.x.toFixed(3) + " m");
  html += propertyValue("Position Y", position.y.toFixed(3) + " m");
  html += propertyValue("Position Z", position.z.toFixed(3) + " m");
  html += '</div>';

  if (item.kind === "magnet") {
    html += '<div class="inspector-group"><div class="inspector-group-title">MAGNETIC MATERIAL</div>';
    const rotation = item.body.rotation();
    const magnetQuaternion = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
    const magnetAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(magnetQuaternion);
    const heading = THREE.MathUtils.radToDeg(Math.atan2(-magnetAxis.z, magnetAxis.x));
    html += propertyInput("Remanence Br", "remanence", item.remanence, "T", "0.05", "1.6", "0.01");
    html += propertyInput("Heading", "heading", heading.toFixed(1), "°", "-180", "180", "1");
    html += propertyValue("Magnetization", (item.remanence / MU0 / 1e6).toFixed(3) + " MA/m");
    html += propertyValue("Pole area", (item.size.y * item.size.z * 1e4).toFixed(2) + " cm²");
    html += propertyValue("Volume", (item.materialVolume * 1e6).toFixed(2) + " cm³");
    html += '<div class="property-note">Uniform, fixed magnetization. End-face surface-pole quadrature integrates finite face area.</div></div>';
  } else if (item.kind === "steel") {
    html += '<div class="inspector-group"><div class="inspector-group-title">MAGNETIC RESPONSE</div>';
    html += propertyInput("Effective susceptibility", "susceptibility", item.susceptibility, "", "0", "500", "1");
    html += propertyValue("Saturation Ms", (item.saturation / 1e6).toFixed(2) + " MA/m");
    html += '<div class="property-note">Spherical soft steel uses a simplified field-energy gradient model.</div></div>';
  } else if (item.kind === "charge") {
    html += '<div class="inspector-group"><div class="inspector-group-title">ELECTRIC CHARGE</div>';
    html += propertyInput("Charge", "charge", item.charge * 1e6, "µC", "-100", "100", "0.1");
    html += propertyValue("Sign", item.charge > 0 ? "Positive" : item.charge < 0 ? "Negative" : "Neutral");
    html += '<div class="property-note">Point-charge approximation. Pair forces use Coulomb’s law in SI units.</div></div>';
  } else if (item.kind === "soft") {
    html += '<div class="inspector-group"><div class="inspector-group-title">DEFORMABLE MESH</div>';
    html += propertyValue("Nodes", String(item.soft.nodes.length));
    html += propertyValue("Distance constraints", String(item.soft.distanceConstraints.length));
    html += propertyValue("Volume constraints", String(item.soft.volumeConstraints.length));
    html += '<div class="property-note">XPBD tetrahedral lattice. The solver preserves edge lengths and signed tetrahedral volume with compliant constraints.</div></div>';
  } else {
    html += '<div class="inspector-group"><div class="inspector-group-title">CONTACT MATERIAL</div>';
    html += propertyValue("Collider", item.imported ? "Convex hull" : item.kind === "sphere" || item.kind === "steel" || item.kind === "charge" ? "Sphere" : "Cuboid");
    html += propertyValue("Density", item.density.toLocaleString() + " kg/m³");
    html += '<div class="property-note">Contact friction and restitution are configured on the Rapier collider.</div></div>';
  }

  if (item.body) {
    const velocity = item.body.linvel();
    html += '<div class="inspector-group"><div class="inspector-group-title">DYNAMICS</div>';
    html += propertyValue("Speed", Math.hypot(velocity.x, velocity.y, velocity.z).toFixed(3) + " m/s");
    html += propertyValue("Force |F|", item.lastForce.length().toFixed(3) + " N");
    if (item.kind === "magnet") html += propertyValue("Torque |τ|", item.lastTorque.length().toFixed(4) + " N·m");
    html += '</div>';
  }

  html += '<div class="inspector-actions"><button id="focus-object" type="button">Focus object</button><button id="zero-velocity" type="button">Stop motion</button></div>';
  content.innerHTML = html;
  content.querySelectorAll("[data-property]").forEach((input) => {
    input.addEventListener("change", () => {
      const key = input.getAttribute("data-property");
      if (key === "mobility" && item.body) {
        item.body.setBodyType(input.value === "fixed" ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic, true);
        renderInspector();
        return;
      }
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      if (key === "remanence") item.remanence = value;
      if (key === "heading" && item.body) {
        const rotation = item.body.rotation();
        const current = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
        const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(current);
        const currentHeading = Math.atan2(-axis.z, axis.x);
        const targetHeading = THREE.MathUtils.degToRad(value);
        const worldYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), targetHeading - currentHeading);
        const updated = worldYaw.multiply(current);
        item.body.setRotation({ x: updated.x, y: updated.y, z: updated.z, w: updated.w }, true);
        item.body.wakeUp();
      }
      if (key === "susceptibility") item.susceptibility = value;
      if (key === "charge") {
        item.charge = value * 1e-6;
        const color = item.charge >= 0 ? 0xc38c51 : 0x668fc0;
        item.mesh.material.color.setHex(color);
      }
      if (key === "charge") item.name = item.charge >= 0 ? "Positive charge" : "Negative charge";
      updateSceneList();
      renderInspector();
    });
  });
  const focus = $("focus-object");
  if (focus) focus.addEventListener("click", () => focusItem(item));
  const stop = $("zero-velocity");
  if (stop && item.body) stop.addEventListener("click", () => {
    item.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    item.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  });
  $("model-note").textContent = item.kind === "magnet"
    ? "A finite rectangular magnet is integrated as two magnetically charged end faces. The model includes force and torque, but not demagnetization or hysteresis."
    : item.kind === "soft"
      ? "This mesh uses compliant tetrahedral XPBD constraints with floor contact only. It does not yet collide with other bodies or itself."
      : item.kind === "steel"
        ? "The steel sphere responds to magnetic-field energy gradients. Its force is paired with an equal-and-opposite reaction on dynamic magnets."
        : "The body responds to forces, torques and contact constraints in the rigid-body solver.";
}

function propertyValue(label, value) {
  return '<div class="property-row"><span>' + label + '</span><span class="property-value">' + value + '</span></div>';
}

function propertyInput(label, key, value, unit, min, max, step) {
  return '<div class="property-row"><label for="prop-' + key + '">' + label + '</label><span style="display:flex;align-items:center;gap:5px"><input id="prop-' + key + '" data-property="' + key + '" type="number" value="' + value + '" min="' + min + '" max="' + max + '" step="' + step + '"><small style="color:#77858c;font-size:9px">' + unit + '</small></span></div>';
}

function findItemFromObject(object) {
  let current = object;
  while (current) {
    if (current.userData && current.userData.item) return current.userData.item;
    current = current.parent;
  }
  return null;
}

function updatePointer(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
}

function onPointerDown(event) {
  if (event.button !== 0 || !renderer) return;
  updatePointer(event);
  const hits = raycaster.intersectObjects(sceneRoot.children, true);
  const item = hits.map((hit) => findItemFromObject(hit.object)).find(Boolean);
  if (!item) return;
  selectItem(item);
  if (!item.body || item.body.bodyType() !== RAPIER.RigidBodyType.Dynamic) return;
  const p = item.body.translation();
  dragPlane.constant = -p.y;
  controls.enabled = false;
  dragState = { item, pointerId: event.pointerId };
  renderer.domElement.setPointerCapture(event.pointerId);
}

function onPointerMove(event) {
  if (!dragState || !renderer) return;
  updatePointer(event);
  const point = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(dragPlane, point)) return;
  dragState.item.body.setTranslation({ x: point.x, y: dragState.item.body.translation().y, z: point.z }, true);
  dragState.item.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  dragState.item.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  syncRenderables();
}

function onPointerUp() {
  if (!dragState) return;
  dragState = null;
  controls.enabled = true;
}

function focusItem(item) {
  if (!item || !item.mesh) return;
  const box = new THREE.Box3().setFromObject(item.mesh);
  const center = box.getCenter(new THREE.Vector3());
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(2.1, 1.6, 2.6));
  controls.update();
}

function addStaticSceneFloor() {
  return;
}

function removeAllItems() {
  for (const soft of softBodies) soft.dispose();
  softBodies.length = 0;
  for (const item of items) {
    if (item.body) world.removeRigidBody(item.body);
    if (item.mesh && item.mesh.parent === sceneRoot) sceneRoot.remove(item.mesh);
    if (item.mesh && item.mesh.geometry && item.kind !== "soft") item.mesh.geometry.dispose();
  }
  items.length = 0;
  for (const spring of springs) {
    sceneRoot.remove(spring.line);
    spring.line.geometry.dispose();
    spring.line.material.dispose();
  }
  springs.length = 0;
  selected = null;
  clearGroup(fieldRoot);
  clearGroup(vectorRoot);
  updateSceneList();
  renderInspector();
}

function rebuildWorld() {
  removeAllItems();
  if (world) world.free();
  createWorld();
  simulationTime = 0;
  stepNumber = 0;
  accumulator = 0;
  fieldRefresh = 1;
  playing = true;
  oneStep = false;
  syncTransport();
  loadPreset(currentPreset, false);
  updateReadout();
}

function loadPreset(name, rebuild = true) {
  currentPreset = name;
  const presetTitles = {
    magnet: "Magnet interaction",
    collision: "Collision stack",
    soft: "Soft material",
    charge: "Electric charge"
  };
  $("project-label").textContent = presetTitles[name] || "Custom experiment";
  if (rebuild) {
    removeAllItems();
  }
  if (name === "magnet") {
    createMagnet(new THREE.Vector3(-0.19, 0.62, 0));
    createMagnet(new THREE.Vector3(0.19, 0.62, 0));
    selectItem(items[0]);
    controls.target.set(0, 0.55, 0);
    camera.position.set(1.8, 1.55, 2.45);
    setStatus("Magnet interaction experiment");
  } else if (name === "collision") {
    createBox(new THREE.Vector3(-0.25, 1.15, 0), { size: new THREE.Vector3(0.3, 0.3, 0.3), color: 0x7f9b8d });
    createBox(new THREE.Vector3(0.1, 1.58, 0), { size: new THREE.Vector3(0.25, 0.25, 0.25), color: 0x8f9da7 });
    createSphere(new THREE.Vector3(0.35, 2.1, 0.1), { radius: 0.09, color: 0x9e8b70 });
    selectItem(items[0]);
    controls.target.set(0, 0.9, 0);
    camera.position.set(2.8, 2.5, 3.3);
    setStatus("Collision and momentum experiment");
  } else if (name === "soft") {
    createSoftMesh(new THREE.Vector3(0, 1.1, 0));
    createBox(new THREE.Vector3(0.4, 0.8, -0.4), { size: new THREE.Vector3(0.28, 0.18, 0.28), color: 0x9a927e });
    selectItem(items[0]);
    controls.target.set(0, 0.6, 0);
    camera.position.set(2.5, 2, 3.2);
    setStatus("XPBD soft-material experiment");
  } else if (name === "charge") {
    createCharge(new THREE.Vector3(-0.38, 0.8, 0), 1e-6);
    createCharge(new THREE.Vector3(0.38, 0.8, 0), -1e-6);
    selectItem(items[0]);
    controls.target.set(0, 0.7, 0);
    camera.position.set(2.2, 1.8, 3);
    setStatus("Electric charge experiment");
  }
  controls.update();
  fieldRefresh = 1;
  updateSceneList();
  updateObjectCount();
  renderInspector();
  updateReadout();
}

function syncTransport() {
  const button = $("play-button");
  button.innerHTML = playing ? "Ⅱ <span>Pause</span>" : "▶ <span>Play</span>";
  button.classList.toggle("paused", !playing);
  setStatus(playing ? "Simulation running" : "Simulation paused", playing ? "ready" : "paused");
}

function addObject(kind) {
  const offset = items.length * 0.055;
  const position = new THREE.Vector3(0.1 + offset, 0.9 + offset, 0.1);
  let item = null;
  if (kind === "magnet") item = createMagnet(new THREE.Vector3(0, 0.75 + offset, 0));
  if (kind === "steel") item = createSteel(new THREE.Vector3(0, 0.75 + offset, 0));
  if (kind === "box") item = createBox(position);
  if (kind === "sphere") item = createSphere(position);
  if (kind === "soft") item = createSoftMesh(new THREE.Vector3(0, 1.1 + offset, 0));
  if (kind === "charge") item = createCharge(position, 1e-6);
  if (item) {
    selectItem(item);
    focusItem(item);
    setStatus(item.name + " added to scene");
  }
}

async function importMesh(file) {
  if (!file) return;
  setStatus("Reading mesh file…");
  const extension = file.name.split(".").pop().toLowerCase();
  try {
    const buffer = await file.arrayBuffer();
    let root;
    if (extension === "obj") {
      root = new OBJLoader().parse(new TextDecoder().decode(buffer));
    } else if (extension === "stl") {
      const geometry = new STLLoader().parse(buffer);
      root = new THREE.Mesh(geometry, makeMaterial(0x8b9e97));
    } else if (extension === "glb" || extension === "gltf") {
      root = await new Promise((resolve, reject) => {
        new GLTFLoader().parse(buffer, "", (gltf) => resolve(gltf.scene), reject);
      });
    } else {
      throw new Error("Supported formats are OBJ, STL, GLB and GLTF.");
    }

    root.updateMatrixWorld(true);
    const positions = [];
    const geometries = [];
    root.traverse((child) => {
      if (!child.isMesh || !child.geometry || !child.geometry.attributes.position) return;
      const geometry = child.geometry.clone();
      geometry.applyMatrix4(child.matrixWorld);
      geometries.push(geometry);
      const attribute = geometry.attributes.position;
      for (let i = 0; i < attribute.count; i++) {
        positions.push(attribute.getX(i), attribute.getY(i), attribute.getZ(i));
      }
    });
    for (const geometry of geometries) geometry.dispose();
    if (positions.length < 12) throw new Error("The file does not contain a usable triangle mesh.");

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const center = geometry.boundingBox.getCenter(new THREE.Vector3());
    geometry.translate(-center.x, -center.y, -center.z);
    geometry.computeBoundingBox();
    const bounds = geometry.boundingBox.getSize(new THREE.Vector3());
    const maxDimension = Math.max(bounds.x, bounds.y, bounds.z);
    if (maxDimension <= 1e-6) throw new Error("The mesh has no measurable size.");
    const scale = 0.7 / maxDimension;
    geometry.scale(scale, scale, scale);
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const scaledSize = geometry.boundingBox.getSize(new THREE.Vector3());
    const vertices = geometry.attributes.position.array;
    const colliderDesc = RAPIER.ColliderDesc.convexHull(vertices);
    if (!colliderDesc) throw new Error("Rapier could not build a convex hull from this mesh.");

    const position = new THREE.Vector3(0, scaledSize.y * 0.5 + 0.7, 0);
    const body = world.createRigidBody(bodyDescriptor(position));
    colliderDesc.setDensity(700).setFriction(0.65).setRestitution(0.12);
    world.createCollider(colliderDesc, body);

    const meshMaterial = makeMaterial(0x8a9f96, { roughness: 0.72, metalness: 0.06 });
    const mesh = new THREE.Mesh(geometry, meshMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = file.name;
    const item = newItem("mesh", file.name, mesh, body, {
      size: scaledSize,
      density: 700,
      collider: colliderDesc,
      imported: true,
      baseColor: 0x8a9f96
    });
    selectItem(item);
    focusItem(item);
    setStatus("Imported " + file.name + " using a convex-hull collider");
  } catch (error) {
    setStatus(error.message || "Mesh import failed", "error");
  }
  $("mesh-upload").value = "";
}

function updateFrame(timestamp) {
  requestAnimationFrame(updateFrame);
  if (!lastFrame) lastFrame = timestamp;
  const elapsed = Math.min((timestamp - lastFrame) / 1000, 0.05);
  lastFrame = timestamp;
  frameCounter++;
  fpsTimer += elapsed;
  if (fpsTimer >= 0.5) {
    $("fps-count").textContent = String(Math.round(frameCounter / fpsTimer));
    fpsTimer = 0;
    frameCounter = 0;
  }

  if (playing) {
    accumulator += elapsed * speed;
    let stepLimit = 0;
    while (accumulator >= FIXED_DT && stepLimit < 16) {
      simulationStep();
      accumulator -= FIXED_DT;
      stepLimit++;
    }
    if (stepLimit >= 16) accumulator = 0;
  } else if (oneStep) {
    simulationStep();
    oneStep = false;
  }

  syncRenderables();
  refreshFieldLines();
  if (forceVectorsVisible) refreshForceVectors();
  controls.update();
  renderer.render(scene, camera);
  updateReadout();
  if (selected && selected.kind !== "soft" && simulationTime > 0 && stepNumber % 15 === 0) renderInspector();
}

function bindUI() {
  document.querySelectorAll("[data-add]").forEach((button) => {
    button.addEventListener("click", () => addObject(button.getAttribute("data-add")));
  });

  document.querySelectorAll("[data-preset]").forEach((button) => {
    button.addEventListener("click", () => {
      currentPreset = button.getAttribute("data-preset");
      rebuildWorld();
    });
  });

  $("play-button").addEventListener("click", () => {
    playing = !playing;
    oneStep = false;
    syncTransport();
  });
  $("step-button").addEventListener("click", () => {
    if (playing) {
      playing = false;
      syncTransport();
    }
    oneStep = true;
  });
  $("reset-button").addEventListener("click", () => rebuildWorld());
  $("speed-select").addEventListener("change", (event) => { speed = Number(event.target.value); });
  $("field-toggle").addEventListener("change", (event) => {
    fieldLinesVisible = event.target.checked;
    fieldRefresh = 1;
    if (!fieldLinesVisible) clearGroup(fieldRoot);
  });
  $("vectors-toggle").addEventListener("change", (event) => {
    forceVectorsVisible = event.target.checked;
    refreshForceVectors();
  });
  $("grid-button").addEventListener("click", () => {
    gridVisible = !gridVisible;
    const grid = scene.getObjectByName("world-grid");
    if (grid) grid.visible = gridVisible;
  });
  $("camera-home").addEventListener("click", () => {
    controls.target.set(0, 0.65, 0);
    camera.position.set(3.7, 3.1, 4.9);
    controls.update();
  });
  $("focus-selected").addEventListener("click", () => focusItem(selected));
  $("delete-selected").addEventListener("click", () => deleteSelected());
  $("clear-button").addEventListener("click", () => {
    removeAllItems();
    fieldRefresh = 1;
    setStatus("Scene cleared");
  });
  $("spring-button").addEventListener("click", () => {
    springMode = !springMode;
    springFirst = null;
    $("spring-button").classList.toggle("active", springMode);
    setStatus(springMode ? "Select the first body, then select the second body." : "Spring tool cancelled");
  });
  $("gravity-slider").addEventListener("input", (event) => {
    gravityMagnitude = Number(event.target.value);
    $("gravity-value").textContent = gravityMagnitude.toFixed(2);
    updateWorldSettings();
  });
  $("iterations-select").addEventListener("change", (event) => {
    solverIterations = Number(event.target.value);
    updateWorldSettings();
  });
  $("ambient-toggle").addEventListener("change", (event) => {
    airResistance = event.target.checked;
    updateWorldSettings();
  });
  $("mesh-upload").addEventListener("change", (event) => importMesh(event.target.files[0]));
  $("help-button").addEventListener("click", openMethods);
  $("open-methods").addEventListener("click", openMethods);
  $("close-methods").addEventListener("click", () => $("methods-dialog").close());
  $("fullscreen-button").addEventListener("click", async () => {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
    else await document.exitFullscreen?.();
  });
}

function deleteSelected() {
  if (!selected) return;
  const item = selected;
  for (let i = springs.length - 1; i >= 0; i--) {
    const spring = springs[i];
    if (spring.a === item || spring.b === item) {
      sceneRoot.remove(spring.line);
      spring.line.geometry.dispose();
      spring.line.material.dispose();
      springs.splice(i, 1);
    }
  }
  if (item.soft) {
    item.soft.dispose();
    const index = softBodies.indexOf(item.soft);
    if (index >= 0) softBodies.splice(index, 1);
  }
  if (item.body) world.removeRigidBody(item.body);
  if (item.mesh && item.mesh.parent === sceneRoot) sceneRoot.remove(item.mesh);
  if (item.mesh && item.mesh.geometry && item.kind !== "soft") item.mesh.geometry.dispose();
  if (item.mesh && item.mesh.material) {
    if (Array.isArray(item.mesh.material)) item.mesh.material.forEach((m) => m.dispose());
    else item.mesh.material.dispose();
  }
  const index = items.indexOf(item);
  if (index >= 0) items.splice(index, 1);
  selected = null;
  fieldRefresh = 1;
  updateSceneList();
  updateObjectCount();
  renderInspector();
  setStatus(item.name + " removed");
}

function openMethods() {
  $("methods-dialog").showModal();
}

async function start() {
  try {
    $("loading-detail").textContent = "Loading Rapier 3D WebAssembly…";
    await RAPIER.init();
    RAPIER_READY = true;
    initRenderer();
    createWorld();
    bindUI();
    loadPreset("magnet", false);
    $("loading-screen").remove();
    syncTransport();
    requestAnimationFrame(updateFrame);
  } catch (error) {
    $("loading-title").textContent = "Physics initialization failed";
    $("loading-detail").textContent = error.message || "The browser could not initialize the physics engine.";
    setStatus(error.message || "Initialization failed", "error");
    console.error(error);
  }
}

start();

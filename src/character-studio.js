import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import RAPIER from "rapier";

const $ = (id) => document.getElementById(id);
const FIXED_DT = 1 / 120;
const DEFAULT_SETTINGS = {
  height: 1.76,
  head: 0.235,
  shoulders: 0.45,
  chest: 0.39,
  waist: 0.29,
  arm: 0.62,
  leg: 0.91,
  thickness: 0.078,
  skin: "#a5a7a2",
  clothes: "#58656c",
  shoes: "#343b40"
};

const sceneItems = [];
let scene, camera, renderer, controls, stageRoot, grid;
let sourceScene = null;
let sourceBuffer = null;
let sourceFileName = "";
let sourceVariants = [];
let selected = null;
let nextId = 1;
let stageLastTime = 0;
let stageAccumulator = 0;
let ragdollWorld = null;
let ragdollGround = null;
let ragdollRunning = false;
let worldGravity = 9.81;
let solverIterations = 8;
let showGrid = true;
let wireframe = false;
let currentTab = "shape";
let loading = false;
let embeddedStart = false;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const worldUp = new THREE.Vector3(0, 1, 0);

function setStatus(message, error = false) {
  $("stage-status").innerHTML = '<i style="background:' + (error ? "#d27c7c" : "#86b59b") + '"></i>' + escapeHtml(message);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function initScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x151b20);
  scene.fog = new THREE.Fog(0x151b20, 10, 25);

  camera = new THREE.PerspectiveCamera(40, 1, 0.01, 70);
  camera.position.set(3.6, 2.5, 4.6);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  $("stage").appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.9, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 1.2;
  controls.maxDistance = 18;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.update();

  scene.add(new THREE.HemisphereLight(0xe5ebec, 0x333c41, 1.5));
  const key = new THREE.DirectionalLight(0xfff5e8, 2.25);
  key.position.set(4, 7, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -7;
  key.shadow.camera.right = 7;
  key.shadow.camera.top = 7;
  key.shadow.camera.bottom = -7;
  key.shadow.bias = -0.0001;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x9cb9d0, 0.62);
  fill.position.set(-5, 3, -4);
  scene.add(fill);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 22),
    new THREE.MeshStandardMaterial({ color: 0x20272c, roughness: 0.96 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  grid = new THREE.GridHelper(20, 80, 0x4b595e, 0x303a3f);
  grid.position.y = 0.002;
  grid.material.transparent = true;
  grid.material.opacity = 0.5;
  scene.add(grid);

  stageRoot = new THREE.Group();
  scene.add(stageRoot);
  resize();
  window.addEventListener("resize", resize);
  renderer.domElement.addEventListener("pointerdown", onStagePointerDown);
}

function resize() {
  if (!renderer || !camera) return;
  const rect = $("stage").getBoundingClientRect();
  renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height), false);
  camera.aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
  camera.updateProjectionMatrix();
}

function makeMaterial(color, roughness = 0.78, metalness = 0.02) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function disposeObject(root) {
  if (!root) return;
  root.traverse((object) => {
    if (object.geometry && object.userData.ownedGeometry) object.geometry.dispose();
    if (object.material && object.userData.ownedMaterial) {
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
      else object.material.dispose();
    }
  });
}

function cloneMaterials(root) {
  root.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    if (Array.isArray(object.material)) {
      object.material = object.material.map((material) => material.clone());
      object.userData.ownedMaterial = true;
    } else if (object.material) {
      object.material = object.material.clone();
      object.userData.ownedMaterial = true;
    }
  });
}

function variantGroups(root) {
  const result = [];
  root.traverse((object) => {
    const name = object.name || "";
    if (/^hero-(default|dirty-beatup)$/i.test(name)) result.push(object);
  });
  return result;
}

function cleanPartName(name) {
  return String(name || "Mesh")
    .replace(/^hero-(default|dirty-beatup)_/i, "")
    .replace(/_0$/, "")
    .replace(/[_-]+/g, " ")
    .trim() || "Mesh";
}

function getMeshStats(root) {
  let vertices = 0;
  let triangles = 0;
  let meshes = 0;
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) return;
    meshes++;
    const position = object.geometry.attributes.position;
    if (position) vertices += position.count;
    const index = object.geometry.index;
    triangles += index ? index.count / 3 : (position ? position.count / 3 : 0);
  });
  return { vertices, triangles, meshes };
}

function sceneSlot() {
  const index = sceneItems.length;
  const offsets = [0, 1.15, -1.15, 2.3, -2.3, 3.45, -3.45];
  return offsets[index] ?? (index % 2 ? -1 : 1) * (2.2 + Math.floor(index / 2) * 1.1);
}

function createImportedInstance(variantName, name, positionX = sceneSlot()) {
  if (!sourceScene) return null;
  const root = sourceScene.clone(true);
  cloneMaterials(root);
  const groups = variantGroups(root);
  let chosenGroup = null;

  if (groups.length) {
    chosenGroup = groups.find((group) => group.name === variantName) || groups[0];
    for (const group of groups) group.visible = group === chosenGroup;
  }

  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  if (chosenGroup) bounds.setFromObject(chosenGroup);
  else bounds.setFromObject(root);
  if (bounds.isEmpty()) bounds.setFromObject(root);
  const center = bounds.getCenter(new THREE.Vector3());
  root.position.set(positionX - center.x, -bounds.min.y, -center.z);
  root.updateMatrixWorld(true);
  stageRoot.add(root);

  const partMap = new Map();
  const isVisibleInVariant = (object) => {
    let current = object;
    while (current && current !== root) {
      if (!current.visible) return false;
      current = current.parent;
    }
    return true;
  };
  root.traverse((object) => {
    if (!object.isMesh || !isVisibleInVariant(object)) return;
    delete object.userData.character;
    const partName = cleanPartName(object.name);
    if (!partMap.has(partName)) partMap.set(partName, []);
    partMap.get(partName).push(object);
  });

  const parts = Array.from(partMap.entries()).map(([partName, meshes]) => {
    const firstMaterial = meshes[0].material;
    const color = Array.isArray(firstMaterial) ? firstMaterial[0]?.color?.getHexString() : firstMaterial?.color?.getHexString();
    return {
      name: partName,
      meshes,
      visible: true,
      color: color ? "#" + color : "#b8b8b8"
    };
  });

  const item = {
    id: nextId++,
    type: "imported",
    name: name || "Imported character",
    variant: chosenGroup?.name || "Model",
    activeGroup: chosenGroup,
    root,
    parts,
    partMap,
    settings: null,
    ragdoll: false,
    stats: getMeshStats(chosenGroup || root),
    scale: 1,
    sourceName: sourceFileName,
    slotX: positionX,
    initialRootPosition: root.position.clone()
  };

  root.userData.characterId = item.id;
  root.traverse((object) => {
    if (object.isMesh) object.userData.characterId = item.id;
  });
  sceneItems.push(item);
  renderLibrary();
  updateStats();
  return item;
}

function createBlankInstance(name = "Blank character", settings = DEFAULT_SETTINGS, positionX = sceneSlot()) {
  const root = new THREE.Group();
  root.position.x = positionX;
  const materialSet = {
    skin: makeMaterial(settings.skin, 0.84, 0),
    clothes: makeMaterial(settings.clothes, 0.88, 0),
    shoes: makeMaterial(settings.shoes, 0.7, 0.04)
  };

  const item = {
    id: nextId++,
    type: "blank",
    name,
    root,
    settings: { ...settings },
    materials: materialSet,
    parts: [],
    ragdoll: false,
    stats: { vertices: 0, triangles: 0, meshes: 0 },
    initialRootPosition: root.position.clone()
  };

  root.userData.characterId = item.id;
  rebuildBlankGeometry(item, false);
  stageRoot.add(root);
  sceneItems.push(item);
  renderLibrary();
  updateStats();
  return item;
}

function createImportedRagdollProxy(item) {
  if (item.ragdollProxy) return item.ragdollProxy;

  item.root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(item.activeGroup || item.root);
  const size = bounds.getSize(new THREE.Vector3());
  const sourceCenter = bounds.getCenter(new THREE.Vector3());
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const settings = {
    height: clamp(size.y, 1.45, 2.05),
    head: 0.235,
    shoulders: clamp(size.x * 0.35, 0.32, 0.62),
    chest: clamp(size.x * 0.29, 0.27, 0.52),
    waist: clamp(size.x * 0.22, 0.20, 0.40),
    arm: clamp(size.x * 0.40, 0.45, 0.82),
    leg: clamp(size.y * 0.51, 0.72, 1.08),
    thickness: clamp(size.x * 0.06, 0.05, 0.12),
    skin: "#9ca29f",
    clothes: "#56636b",
    shoes: "#343b40"
  };

  const proxy = {
    id: nextId++,
    type: "blank",
    name: item.name + " ragdoll proxy",
    root: new THREE.Group(),
    settings,
    materials: {
      skin: makeMaterial(settings.skin, 0.84, 0),
      clothes: makeMaterial(settings.clothes, 0.88, 0),
      shoes: makeMaterial(settings.shoes, 0.7, 0.04)
    },
    parts: [],
    ragdoll: false,
    stats: { vertices: 0, triangles: 0, meshes: 0 }
  };

  proxy.root.position.set(sourceCenter.x, -bounds.min.y, sourceCenter.z);
  proxy.root.userData.characterId = item.id;
  rebuildBlankGeometry(proxy, false);
  proxy.root.traverse((object) => {
    object.userData.characterId = item.id;
  });
  proxy.root.visible = false;
  stageRoot.add(proxy.root);
  item.ragdollProxy = proxy;
  return proxy;
}

function removeBlankGeometry(item) {
  for (const part of item.parts) {
    item.root.remove(part.mesh);
    if (part.mesh.geometry) part.mesh.geometry.dispose();
  }
  item.parts.length = 0;
}

function addRoundedPart(item, name, center, dimensions, materialKey, cornerRadius = 0.035) {
  const geometry = new RoundedBoxGeometry(
    dimensions.x, dimensions.y, dimensions.z, 5,
    Math.min(cornerRadius, dimensions.x * 0.22, dimensions.y * 0.22, dimensions.z * 0.22)
  );
  const mesh = new THREE.Mesh(geometry, item.materials[materialKey]);
  mesh.position.copy(center);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.characterId = item.id;
  mesh.userData.part = name;
  item.root.add(mesh);

  const part = {
    name,
    mesh,
    shape: "box",
    center: center.clone(),
    dimensions: dimensions.clone(),
    radius: 0,
    halfLength: 0,
    materialKey,
    jointStart: center.clone().add(new THREE.Vector3(0, dimensions.y / 2, 0)),
    jointEnd: center.clone().add(new THREE.Vector3(0, -dimensions.y / 2, 0)),
    body: null
  };
  item.parts.push(part);
  return part;
}

function addSpherePart(item, name, center, radius, materialKey) {
  const geometry = new THREE.SphereGeometry(radius, 24, 16);
  const mesh = new THREE.Mesh(geometry, item.materials[materialKey]);
  mesh.position.copy(center);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.characterId = item.id;
  mesh.userData.part = name;
  item.root.add(mesh);

  const part = {
    name,
    mesh,
    shape: "sphere",
    center: center.clone(),
    dimensions: new THREE.Vector3(radius * 2, radius * 2, radius * 2),
    radius,
    halfLength: 0,
    materialKey,
    jointStart: center.clone().add(new THREE.Vector3(0, -radius, 0)),
    jointEnd: center.clone().add(new THREE.Vector3(0, radius, 0)),
    body: null
  };
  item.parts.push(part);
  return part;
}

function addCapsulePart(item, name, start, end, radius, materialKey) {
  const direction = end.clone().sub(start);
  const length = Math.max(direction.length(), 0.005);
  const rotation = new THREE.Quaternion().setFromUnitVectors(worldUp, direction.normalize());
  const center = start.clone().add(end).multiplyScalar(0.5);
  const geometry = new THREE.CapsuleGeometry(radius, length, 6, 14);
  const mesh = new THREE.Mesh(geometry, item.materials[materialKey]);
  mesh.position.copy(center);
  mesh.quaternion.copy(rotation);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.characterId = item.id;
  mesh.userData.part = name;
  item.root.add(mesh);

  const part = {
    name,
    mesh,
    shape: "capsule",
    center: center.clone(),
    dimensions: new THREE.Vector3(radius * 2, length + radius * 2, radius * 2),
    radius,
    halfLength: length / 2,
    materialKey,
    jointStart: start.clone(),
    jointEnd: end.clone(),
    body: null
  };
  item.parts.push(part);
  return part;
}

function rebuildBlankGeometry(item, preservePose = false) {
  if (item.ragdoll) stopRagdoll(item, false);
  removeBlankGeometry(item);

  const s = item.settings;
  const scale = s.height / DEFAULT_SETTINGS.height;
  const legLength = s.leg * scale;
  const headRadius = s.head * 0.47 * scale;
  const shoulderWidth = s.shoulders * scale;
  const chestWidth = s.chest * scale;
  const waistWidth = s.waist * scale;
  const armLength = s.arm * scale;
  const thickness = s.thickness * scale;

  const pelvisY = legLength + 0.12 * scale;
  const chestY = legLength + 0.42 * scale;
  const shoulderY = legLength + 0.59 * scale;
  const headY = legLength + 0.83 * scale;

  addRoundedPart(
    item, "Pelvis",
    new THREE.Vector3(0, pelvisY, 0),
    new THREE.Vector3(waistWidth * 1.08, 0.22 * scale, 0.205 * scale),
    "clothes", 0.05 * scale
  );

  addRoundedPart(
    item, "Torso",
    new THREE.Vector3(0, chestY, 0),
    new THREE.Vector3(chestWidth, 0.43 * scale, 0.22 * scale),
    "clothes", 0.055 * scale
  );

  addCapsulePart(
    item, "Neck",
    new THREE.Vector3(0, chestY + 0.22 * scale, 0),
    new THREE.Vector3(0, headY - headRadius * 0.82, 0),
    thickness * 0.55,
    "skin"
  );

  addSpherePart(item, "Head", new THREE.Vector3(0, headY, 0), headRadius, "skin");

  for (const side of [-1, 1]) {
    const sideName = side < 0 ? "Left" : "Right";
    const shoulder = new THREE.Vector3(side * shoulderWidth * 0.5, shoulderY, 0);
    const elbow = new THREE.Vector3(
      side * (shoulderWidth * 0.5 + armLength * 0.40),
      shoulderY - armLength * 0.24,
      0
    );
    const wrist = new THREE.Vector3(
      side * (shoulderWidth * 0.5 + armLength * 0.82),
      shoulderY - armLength * 0.43,
      0
    );
    const handEnd = new THREE.Vector3(
      wrist.x + side * 0.085 * scale,
      wrist.y - 0.035 * scale,
      0
    );

    addCapsulePart(item, sideName + " upper arm", shoulder, elbow, thickness * 0.66, "skin");
    addCapsulePart(item, sideName + " forearm", elbow, wrist, thickness * 0.55, "skin");
    addSpherePart(item, sideName + " hand", handEnd, thickness * 0.64, "skin");

    const hip = new THREE.Vector3(side * waistWidth * 0.27, legLength + 0.005 * scale, 0);
    const knee = new THREE.Vector3(side * waistWidth * 0.31, legLength * 0.52, 0);
    const ankle = new THREE.Vector3(side * waistWidth * 0.31, 0.115 * scale, 0);
    const footCenter = new THREE.Vector3(side * waistWidth * 0.31, 0.065 * scale, 0.075 * scale);

    addCapsulePart(item, sideName + " thigh", hip, knee, thickness * 0.95, "clothes");
    addCapsulePart(item, sideName + " shin", knee, ankle, thickness * 0.70, "clothes");
    addRoundedPart(
      item, sideName + " foot", footCenter,
      new THREE.Vector3(0.115 * scale, 0.105 * scale, 0.245 * scale),
      "shoes", 0.035 * scale
    );
  }

  item.root.updateMatrixWorld(true);
  item.stats = getMeshStats(item.root);
  if (preservePose) {
    item.root.position.x = preservePose.position.x;
  }
}

function updatePartColors(item) {
  if (item.type !== "blank") return;
  item.materials.skin.color.set(item.settings.skin);
  item.materials.clothes.color.set(item.settings.clothes);
  item.materials.shoes.color.set(item.settings.shoes);
}

function createBlankSettingsControls(item) {
  const s = item.settings;
  return '<div class="control-group"><div class="control-title">BODY PROPORTIONS</div>' +
    rangeControl("Overall height", "height", s.height, 1.45, 2.05, 0.01, "m") +
    rangeControl("Head size", "head", s.head, 0.17, 0.32, 0.005, "m") +
    rangeControl("Shoulder width", "shoulders", s.shoulders, 0.32, 0.62, 0.005, "m") +
    rangeControl("Chest width", "chest", s.chest, 0.27, 0.52, 0.005, "m") +
    rangeControl("Waist width", "waist", s.waist, 0.20, 0.40, 0.005, "m") +
    rangeControl("Arm length", "arm", s.arm, 0.45, 0.82, 0.005, "m") +
    rangeControl("Leg length", "leg", s.leg, 0.72, 1.08, 0.005, "m") +
    rangeControl("Limb thickness", "thickness", s.thickness, 0.05, 0.12, 0.002, "m") +
    '<div class="inspector-note">This is a low-detail, neutral blockout. The dimensions are editable design parameters, not measurements of a real person.</div></div>';
}

function rangeControl(label, key, value, min, max, step, unit) {
  return '<div class="range-row"><div class="range-head"><label for="setting-' + key + '">' + label + '</label><output id="output-' + key + '">' + Number(value).toFixed(key === "height" || key === "leg" || key === "arm" ? 2 : 3) + ' ' + unit + '</output></div><input type="range" id="setting-' + key + '" data-setting="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"></div>';
}

function renderLibrary() {
  const list = $("character-list");
  list.innerHTML = "";
  $("character-count").textContent = String(sceneItems.length);

  if (!sceneItems.length) {
    const empty = document.createElement("div");
    empty.className = "empty-library";
    empty.textContent = "Create a blank character or import a GLB to begin.";
    list.appendChild(empty);
  }

  for (const item of sceneItems) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "library-item" + (selected === item ? " selected" : "");
    const swatch = document.createElement("span");
    swatch.className = "library-swatch";
    swatch.style.background = item.type === "blank" ? item.settings.clothes : "#829b8d";
    const label = document.createElement("span");
    label.textContent = item.name;
    const kind = document.createElement("small");
    kind.textContent = item.type === "blank" ? "TEMPLATE" : item.variant === "Model" ? "GLB" : item.variant.replace("hero-", "").toUpperCase();
    button.append(swatch, label, kind);
    button.addEventListener("click", () => selectCharacter(item));
    list.appendChild(button);
  }
}

function renderParts() {
  const target = $("parts-list");
  target.innerHTML = "";

  if (!selected) {
    target.innerHTML = '<div class="empty-parts">Parts appear here after a model is loaded.</div>';
    return;
  }

  let parts = [];
  if (selected.type === "blank") {
    parts = selected.parts.map((part) => ({ name: part.name, visible: part.mesh.visible, kind: "template" }));
  } else {
    parts = selected.parts.map((part) => ({ name: part.name, visible: part.visible, kind: "mesh" }));
  }

  for (const part of parts) {
    const row = document.createElement("label");
    row.className = "part-row";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = part.visible;
    checkbox.addEventListener("change", () => {
      if (selected.type === "blank") {
        const match = selected.parts.find((item) => item.name === part.name);
        if (match) match.mesh.visible = checkbox.checked;
      } else {
        const match = selected.parts.find((item) => item.name === part.name);
        if (match) {
          match.visible = checkbox.checked;
          match.meshes.forEach((mesh) => { mesh.visible = checkbox.checked; });
        }
      }
      updateStats();
    });
    const label = document.createElement("span");
    label.textContent = part.name;
    const chip = document.createElement("small");
    chip.className = "part-chip";
    chip.textContent = part.kind === "template" ? "PART" : "MESH";
    row.append(checkbox, label, chip);
    target.appendChild(row);
  }
}

function selectCharacter(item) {
  const previous = selected;
  if (ragdollRunning && previous && previous !== item) stopRagdoll(previous, true);
  selected = item || null;
  renderLibrary();
  renderParts();
  renderInspector();
  updateToolbar();
  if (item?.type === "imported" && $("variant-select")) {
    $("variant-select").value = item.variant;
  }
  updateStats();
  $("project-name").textContent = item ? item.name : "Untitled character";
  $("stage-readout").textContent = item ? item.name + " · " + (item.type === "blank" ? "blank template" : item.variant) : "No character selected";
  if (item) focusCharacter(item);
}

function stopAnyRagdollExcept(item) {
  if (ragdollRunning && selected && selected !== item) stopRagdoll(selected, true);
}

function updateToolbar() {
  $("duplicate-button").disabled = !selected;
  $("remove-character").disabled = !selected;
  const toggle = $("ragdoll-toggle");
  const available = !!selected;
  toggle.disabled = !available;
  toggle.checked = available && selected.ragdoll;
  $("ragdoll-state").textContent = toggle.checked ? "On" : "Off";
  $("ragdoll-state").style.color = toggle.checked ? "#a8d0b6" : "#7c898f";
  if (selected && selected.type === "blank") {
    $("rig-status").innerHTML = '<span class="rig-dot" style="background:#8fb99e"></span><div><b>Generated articulated proxy</b><small>16 rigid segments with spherical and hinge-style joints. This is a rigid-body teaching model, not anatomical animation.</small></div>';
  } else if (selected && selected.type === "imported") {
    $("rig-status").innerHTML = '<span class="rig-dot"></span><div><b>No armature detected</b><small>This GLB has no skeleton or skin weights. Ragdoll mode hides the source mesh and simulates a proportion-matched proxy instead. It does not deform the imported geometry.</small></div>';
  } else {
    $("rig-status").innerHTML = '<span class="rig-dot"></span><div><b>No armature detected</b><small>Blank templates use a generated articulated proxy. Imported models need bones and skin weights for mesh-driven ragdoll.</small></div>';
  }
}

function renderInspector() {
  const target = $("inspector-content");
  $("inspector-name").textContent = selected ? selected.name : "Blank character";
  if (!selected) {
    target.innerHTML = '<div class="inspector-empty"><b>Nothing selected</b><span>Create or import a character to edit its properties.</span></div>';
    return;
  }

  document.querySelectorAll(".inspector-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.tab === currentTab);
  });

  if (currentTab === "shape") {
    if (selected.type === "blank") {
      target.innerHTML = createBlankSettingsControls(selected);
      target.querySelectorAll("[data-setting]").forEach((input) => {
        input.addEventListener("input", () => {
          const key = input.dataset.setting;
          selected.settings[key] = Number(input.value);
          const output = $("output-" + key);
          const digits = key === "height" || key === "leg" || key === "arm" ? 2 : 3;
          output.textContent = Number(input.value).toFixed(digits) + " m";
          const item = selected;
          rebuildBlankGeometry(item);
          renderParts();
          updateStats();
          if (item.ragdoll) stopRagdoll(item, true);
        });
      });
    } else {
      target.innerHTML = '<div class="control-group"><div class="control-title">TRANSFORM</div>' +
        rangeControl("Overall scale", "modelScale", selected.scale || 1, 0.35, 2.5, 0.01, "×") +
        rangeControl("Width", "modelWidth", selected.root.scale.x, 0.5, 1.8, 0.01, "×") +
        rangeControl("Height", "modelHeight", selected.root.scale.y, 0.5, 1.8, 0.01, "×") +
        rangeControl("Depth", "modelDepth", selected.root.scale.z, 0.5, 1.8, 0.01, "×") +
        '<div class="inspector-note">Imported geometry is static. Proportion controls transform the model as a whole; they do not deform its underlying vertices or create a skeleton.</div></div>';
      target.querySelectorAll('input[type="range"]').forEach((input) => {
        input.addEventListener("input", () => {
          const key = input.dataset.setting;
          const v = Number(input.value);
          if (key === "modelScale") {
            selected.scale = v;
            selected.root.scale.set(v, v, v);
          }
          if (key === "modelWidth") selected.root.scale.x = v * (selected.scale || 1);
          if (key === "modelHeight") selected.root.scale.y = v * (selected.scale || 1);
          if (key === "modelDepth") selected.root.scale.z = v * (selected.scale || 1);
          const suffix = key === "modelScale" ? " ×" : " ×";
          $("output-" + key).textContent = v.toFixed(2) + suffix;
          updateStats();
        });
      });
    }
    return;
  }

  if (currentTab === "material") {
    if (selected.type === "blank") {
      target.innerHTML = '<div class="control-group"><div class="control-title">SURFACE COLORS</div>' +
        colorControl("Skin / exposed areas", "skin", selected.settings.skin) +
        colorControl("Clothing", "clothes", selected.settings.clothes) +
        colorControl("Footwear", "shoes", selected.settings.shoes) +
        '<div class="inspector-note">A neutral blank blockout uses separate surface groups. Use the exported GLB as the base for a more detailed model.</div></div>';
    } else {
      target.innerHTML = '<div class="control-group"><div class="control-title">SELECTED MESH MATERIALS</div>' +
        selected.parts.map((part, index) =>
          '<div class="color-row"><label for="mesh-color-' + index + '">' + escapeHtml(part.name) + '</label><input type="color" id="mesh-color-' + index + '" data-part-color="' + index + '" value="' + part.color + '"></div>'
        ).join("") +
        '<div class="inspector-note">The source textures remain in place. The selected color multiplies the base material color, so it may tint rather than replace the original texture.</div></div>';
    }
    target.querySelectorAll("[data-color]").forEach((input) => {
      input.addEventListener("input", () => {
        selected.settings[input.dataset.color] = input.value;
        updatePartColors(selected);
      });
    });
    target.querySelectorAll("[data-part-color]").forEach((input) => {
      input.addEventListener("input", () => {
        const part = selected.parts[Number(input.dataset.partColor)];
        part.color = input.value;
        for (const mesh of part.meshes) {
          const applyColor = (material) => { if (material?.color) material.color.set(input.value); };
          if (Array.isArray(mesh.material)) mesh.material.forEach(applyColor);
          else applyColor(mesh.material);
        }
      });
    });
    return;
  }

  if (currentTab === "physics") {
    if (selected.type === "blank") {
      target.innerHTML = '<div class="control-group"><div class="control-title">ARTICULATED MODEL</div>' +
        propertyLine("Physical segments", "14") +
        propertyLine("Joint layout", "Ball + hinge") +
        propertyLine("Default state", "Ragdoll off") +
        '<div class="inspector-note">The blank mesh is split into rigid segments. Each segment has its own mass and inertia from its collider geometry and density, and adjacent segments are connected by joints. This demonstrates linked rigid-body dynamics. It does not reproduce muscle forces, active balance, tendon stiffness, soft tissue, cartilage, skin deformation, joint capsules or validated human segment inertias.</div>' +
        '<label class="check-row"><input id="show-rig-overlay" type="checkbox"> Show joint anchors</label></div>';
      const overlay = target.querySelector("#show-rig-overlay");
      if (overlay) overlay.addEventListener("change", () => showJointMarkers(selected, overlay.checked));
    } else {
      const stats = selected.stats;
      target.innerHTML = '<div class="control-group"><div class="control-title">IMPORTED MESH</div>' +
        propertyLine("Vertices", stats.vertices.toLocaleString()) +
        propertyLine("Triangles", Math.round(stats.triangles).toLocaleString()) +
        propertyLine("Mesh parts", String(selected.parts.length)) +
        propertyLine("Armature", "Not present") +
        propertyLine("Animations", "Not embedded") +
        '<div class="inspector-note">This GLB cannot drive a true mesh ragdoll because it has no bones or skin weights. Ragdoll mode instead hides the source and shows a generated, proportion-matched rigid-body proxy. It is a separate approximation, not a deformation of the uploaded character.</div></div>';
    }
  }
}

function colorControl(label, key, value) {
  return '<div class="color-row"><label for="color-' + key + '">' + label + '</label><input type="color" id="color-' + key + '" data-color="' + key + '" value="' + value + '"></div>';
}

function propertyLine(label, value) {
  return '<div class="property-line"><span>' + label + '</span><b>' + value + '</b></div>';
}

function showJointMarkers(item, visible) {
  if (!item) return;
  if (!item.jointMarkers) {
    item.jointMarkers = new THREE.Group();
    for (const part of item.parts) {
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0xe0b87b })
      );
      marker.position.copy(part.center);
      item.jointMarkers.add(marker);
    }
    item.root.add(item.jointMarkers);
  }
  item.jointMarkers.visible = visible;
}

function updateStats() {
  if (!selected) {
    $("mesh-stats").textContent = "No mesh loaded";
    $("stage-readout").textContent = "No character selected";
    return;
  }
  const stats = selected.type === "blank" ? selected.stats : getMeshStats(selected.activeGroup || selected.root);
  $("mesh-stats").textContent = stats.vertices.toLocaleString() + " vertices · " + Math.round(stats.triangles).toLocaleString() + " triangles · " + stats.meshes + " meshes";
  $("stage-readout").textContent = selected.name + " · " + (selected.type === "blank" ? "procedural template" : selected.variant);
}

function focusCharacter(item) {
  if (!item?.root) return;
  item.root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(item.activeGroup || item.root);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const distance = Math.max(2.6, Math.max(size.x, size.y, size.z) * 2.6);
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(distance * 0.78, distance * 0.5, distance));
  controls.update();
}

function onStagePointerDown(event) {
  if (event.button !== 0 || !renderer) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(stageRoot.children, true);
  for (const hit of hits) {
    let current = hit.object;
    while (current && current.userData.characterId === undefined) current = current.parent;
    if (current?.userData.characterId !== undefined) {
      const item = sceneItems.find((candidate) => candidate.id === current.userData.characterId);
      if (item) {
        selectCharacter(item);
        break;
      }
    }
  }
}

function resetCamera() {
  controls.target.set(0, 0.9, 0);
  camera.position.set(3.6, 2.5, 4.6);
  controls.update();
}

function addNewBlank() {
  const item = createBlankInstance("Blank character");
  selectCharacter(item);
  focusCharacter(item);
  setStatus("Blank character created");
}

function duplicateSelected() {
  if (!selected) return;
  let copy;
  const name = selected.name + " copy";
  if (selected.type === "blank") {
    copy = createBlankInstance(name, { ...selected.settings });
    copy.root.position.x = sceneSlot();
  } else {
    copy = createImportedInstance(selected.variant, name);
    if (copy) {
      for (const sourcePart of selected.parts) {
        const targetPart = copy.parts.find((part) => part.name === sourcePart.name);
        if (!targetPart) continue;
        targetPart.visible = sourcePart.visible;
        targetPart.meshes.forEach((mesh) => {
          mesh.visible = sourcePart.visible;
          const change = (material) => { if (material?.color) material.color.set(sourcePart.color); };
          if (Array.isArray(mesh.material)) mesh.material.forEach(change);
          else change(mesh.material);
        });
      }
    }
  }
  if (copy) {
    selectCharacter(copy);
    focusCharacter(copy);
    setStatus("Variation duplicated");
  }
}

function addSourceVariant(variantName) {
  if (!sourceScene) {
    setStatus("Import a GLB first", true);
    return;
  }
  const label = variantName === "hero-dirty-beatup" ? "Nathan Drake · Beat-up" : variantName === "hero-default" ? "Nathan Drake · Default" : "Imported character";
  const item = createImportedInstance(variantName, label);
  if (item) {
    selectCharacter(item);
    focusCharacter(item);
    setStatus(label + " added");
  }
}

function updateVariantMenu() {
  const control = $("variant-control");
  const select = $("variant-select");
  if (!sourceVariants.length) {
    control.hidden = true;
    return;
  }
  control.hidden = false;
  select.innerHTML = "";
  for (const variant of sourceVariants) {
    const option = document.createElement("option");
    option.value = variant.name;
    option.textContent = variant.label;
    select.appendChild(option);
  }
}

function destroyCharacter(item) {
  if (!item) return;
  if (item.ragdoll) stopRagdoll(item, false);
  if (item.ragdollProxy) {
    stageRoot.remove(item.ragdollProxy.root);
    removeBlankGeometry(item.ragdollProxy);
    Object.values(item.ragdollProxy.materials).forEach((material) => material.dispose());
  }
  if (item.root) {
    stageRoot.remove(item.root);
    disposeObject(item.root);
  }
  if (item.materials) {
    Object.values(item.materials).forEach((material) => material.dispose());
  }
}

function removeSelected() {
  if (!selected) return;
  const item = selected;
  destroyCharacter(item);
  const index = sceneItems.indexOf(item);
  if (index >= 0) sceneItems.splice(index, 1);
  selected = null;
  renderLibrary();
  renderParts();
  renderInspector();
  updateToolbar();
  updateStats();
  $("project-name").textContent = "Untitled character";
  setStatus(item.name + " removed");
}

function resetSelected() {
  if (!selected) return;
  if (selected.type === "blank") {
    Object.assign(selected.settings, DEFAULT_SETTINGS);
    updatePartColors(selected);
    rebuildBlankGeometry(selected);
    if (selected.materials.skin.color) selected.materials.skin.color.set(DEFAULT_SETTINGS.skin);
    if (selected.materials.clothes.color) selected.materials.clothes.color.set(DEFAULT_SETTINGS.clothes);
    if (selected.materials.shoes.color) selected.materials.shoes.color.set(DEFAULT_SETTINGS.shoes);
  } else {
    const old = selected;
    const oldIndex = sceneItems.indexOf(old);
    if (oldIndex >= 0) sceneItems.splice(oldIndex, 1);
    destroyCharacter(old);
    const replacement = createImportedInstance(old.variant, old.name, old.slotX);
    selectCharacter(replacement);
  }
  renderInspector();
  renderParts();
  updateStats();
  setStatus("Design reset");
}

function enableRagdoll(item) {
  if (!item || item.ragdoll) return;
  const visual = item.type === "blank" ? item : createImportedRagdollProxy(item);
  if (item.type === "imported") {
    item.root.visible = false;
    visual.root.visible = true;
  }

  try {
    const world = new RAPIER.World({ x: 0, y: -worldGravity, z: 0 });
    world.timestep = FIXED_DT;
    world.integrationParameters.numSolverIterations = solverIterations;
    const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.1, 0));
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(10, 0.1, 10).setFriction(0.88).setRestitution(0.02),
      groundBody
    );

    for (const part of visual.parts) {
      const worldPosition = part.mesh.getWorldPosition(new THREE.Vector3());
      const worldRotation = part.mesh.getWorldQuaternion(new THREE.Quaternion());
      const descriptor = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(worldPosition.x, worldPosition.y, worldPosition.z)
        .setRotation({ x: worldRotation.x, y: worldRotation.y, z: worldRotation.z, w: worldRotation.w })
        .setCanSleep(false)
        .setLinearDamping(0.025)
        .setAngularDamping(0.08)
        .setCcdEnabled(true);

      const body = world.createRigidBody(descriptor);
      let collider;

      if (part.shape === "sphere") {
        collider = RAPIER.ColliderDesc.ball(part.radius);
      } else if (part.shape === "capsule") {
        collider = RAPIER.ColliderDesc.capsule(part.halfLength, part.radius);
      } else {
        collider = RAPIER.ColliderDesc.cuboid(
          part.dimensions.x * 0.46,
          part.dimensions.y * 0.46,
          part.dimensions.z * 0.46
        );
      }

      collider.setDensity(820).setFriction(0.72).setRestitution(0.04);
      world.createCollider(collider, body);
      part.body = body;
    }

    const localAnchor = (part, worldPoint) => {
      const center = part.mesh.getWorldPosition(new THREE.Vector3());
      const rotation = part.mesh.getWorldQuaternion(new THREE.Quaternion()).invert();
      return worldPoint.clone().sub(center).applyQuaternion(rotation);
    };

    const connect = (aName, bName, anchorPoint, jointType = "spherical") => {
      const a = visual.parts.find((part) => part.name === aName);
      const b = visual.parts.find((part) => part.name === bName);
      if (!a || !b) return;
      const worldAnchor = visual.root.localToWorld(anchorPoint.clone());
      const aAnchor = localAnchor(a, worldAnchor);
      const bAnchor = localAnchor(b, worldAnchor);
      let params;

      if (jointType === "hinge") {
        params = RAPIER.JointData.revolute(
          { x: aAnchor.x, y: aAnchor.y, z: aAnchor.z },
          { x: bAnchor.x, y: bAnchor.y, z: bAnchor.z },
          { x: 1, y: 0, z: 0 }
        );
      } else {
        params = RAPIER.JointData.spherical(
          { x: aAnchor.x, y: aAnchor.y, z: aAnchor.z },
          { x: bAnchor.x, y: bAnchor.y, z: bAnchor.z }
        );
      }
      params.contactsEnabled = false;
      world.createImpulseJoint(params, a.body, b.body, true);
    };

    const findPart = (name) => visual.parts.find((part) => part.name === name);
    const hipY = visual.settings.leg * (visual.settings.height / DEFAULT_SETTINGS.height) + 0.22;
    const chestY = visual.settings.leg * (visual.settings.height / DEFAULT_SETTINGS.height) + 0.42;
    const shoulderY = visual.settings.leg * (visual.settings.height / DEFAULT_SETTINGS.height) + 0.59;
    const headRadius = visual.settings.head * 0.47 * (visual.settings.height / DEFAULT_SETTINGS.height);

    connect("Pelvis", "Torso", new THREE.Vector3(0, hipY, 0));
    connect("Torso", "Neck", new THREE.Vector3(0, chestY + 0.21, 0));
    connect("Neck", "Head", new THREE.Vector3(0, visual.settings.leg * (visual.settings.height / DEFAULT_SETTINGS.height) + 0.83 - headRadius * 0.85, 0));

    for (const side of [-1, 1]) {
      const sideName = side < 0 ? "Left" : "Right";
      const shoulderAnchor = new THREE.Vector3(side * visual.settings.shoulders * 0.5, shoulderY, 0);
      const armLength = visual.settings.arm * (visual.settings.height / DEFAULT_SETTINGS.height);
      const elbowAnchor = new THREE.Vector3(side * (visual.settings.shoulders * 0.5 + armLength * 0.40), shoulderY - armLength * 0.24, 0);
      const wristAnchor = new THREE.Vector3(side * (visual.settings.shoulders * 0.5 + armLength * 0.82), shoulderY - armLength * 0.43, 0);
      connect("Torso", sideName + " upper arm", shoulderAnchor);
      connect(sideName + " upper arm", sideName + " forearm", elbowAnchor, "hinge");
      connect(sideName + " forearm", sideName + " hand", wristAnchor);

      const hipAnchor = new THREE.Vector3(side * visual.settings.waist * 0.27, hipY - 0.21, 0);
      const kneeAnchor = new THREE.Vector3(side * visual.settings.waist * 0.31, visual.settings.leg * 0.52, 0);
      const ankleAnchor = new THREE.Vector3(side * visual.settings.waist * 0.31, 0.115, 0);
      connect("Pelvis", sideName + " thigh", hipAnchor);
      connect(sideName + " thigh", sideName + " shin", kneeAnchor, "hinge");
      connect(sideName + " shin", sideName + " foot", ankleAnchor);
    }

    ragdollWorld = world;
    ragdollGround = groundBody;
    ragdollRunning = true;
    item.ragdollVisual = visual;
    item.ragdoll = true;
    $("ragdoll-state").textContent = "On";
    $("ragdoll-state").style.color = "#a8d0b6";
    setStatus(item.type === "blank" ? "Ragdoll proxy active" : "Generated proxy active · source mesh hidden");
  } catch (error) {
    if (ragdollWorld) ragdollWorld.free();
    ragdollWorld = null;
    ragdollRunning = false;
    item.ragdoll = false;
    item.ragdollVisual = null;
    if (item.type === "imported") {
      item.root.visible = true;
      if (item.ragdollProxy) item.ragdollProxy.root.visible = false;
    }
    $("ragdoll-toggle").checked = false;
    $("ragdoll-state").textContent = "Off";
    setStatus("Could not start ragdoll: " + error.message, true);
  }
}

function syncRagdoll(item) {
  if (!item || !ragdollRunning) return;
  const visual = item.ragdollVisual || item;
  const rootWorldRotation = visual.root.getWorldQuaternion(new THREE.Quaternion()).invert();
  for (const part of visual.parts) {
    if (!part.body) continue;
    const p = part.body.translation();
    const r = part.body.rotation();
    const worldPosition = new THREE.Vector3(p.x, p.y, p.z);
    const worldRotation = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    visual.root.worldToLocal(worldPosition);
    part.mesh.position.copy(worldPosition);
    part.mesh.quaternion.copy(rootWorldRotation).multiply(worldRotation);
    part.center.copy(part.mesh.position);
  }
  visual.root.updateMatrixWorld(true);
}

function stopRagdoll(item, keepPose = true) {
  if (!item?.ragdoll) return;
  if (keepPose) syncRagdoll(item);
  if (ragdollWorld) {
    ragdollWorld.free();
    ragdollWorld = null;
  }
  ragdollGround = null;
  ragdollRunning = false;
  const visual = item.ragdollVisual || item;
  for (const part of visual.parts) part.body = null;
  item.ragdollVisual = null;
  item.ragdoll = false;
  rebuildBlankGeometry(visual, false);
  if (item.type === "imported") {
    item.root.visible = true;
    if (item.ragdollProxy) item.ragdollProxy.root.visible = false;
  }
  $("ragdoll-state").textContent = "Off";
  $("ragdoll-state").style.color = "#7c898f";
  if ($("ragdoll-toggle")) $("ragdoll-toggle").checked = false;
}

function stopAnyRagdoll() {
  if (ragdollRunning && selected) stopRagdoll(selected, true);
}

function addEventHandlers() {
  $("blank-button").addEventListener("click", addNewBlank);
  $("model-upload").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) loadModelFile(file);
    event.target.value = "";
  });
  $("duplicate-button").addEventListener("click", duplicateSelected);
  $("add-default").addEventListener("click", () => addSourceVariant(sourceVariants.find((variant) => variant.name === "hero-default")?.name || sourceVariants[0]?.name));
  $("add-beatup").addEventListener("click", () => addSourceVariant(sourceVariants.find((variant) => variant.name === "hero-dirty-beatup")?.name || sourceVariants[0]?.name));
  $("remove-character").addEventListener("click", removeSelected);
  $("reset-view").addEventListener("click", resetCamera);
  $("reset-design").addEventListener("click", resetSelected);
  $("toggle-grid").addEventListener("click", () => {
    showGrid = !showGrid;
    grid.visible = showGrid;
    $("toggle-grid").classList.toggle("active", !showGrid);
  });
  $("toggle-wireframe").addEventListener("click", () => {
    wireframe = !wireframe;
    for (const item of sceneItems) {
      item.root.traverse((object) => {
        if (!object.isMesh) return;
        const update = (material) => { if (material && "wireframe" in material) material.wireframe = wireframe; };
        if (Array.isArray(object.material)) object.material.forEach(update);
        else update(object.material);
      });
    }
    $("toggle-wireframe").classList.toggle("active", wireframe);
  });

  $("ragdoll-toggle").addEventListener("change", (event) => {
    if (!selected) {
      event.target.checked = false;
      return;
    }
    if (event.target.checked) enableRagdoll(selected);
    else stopRagdoll(selected, true);
  });

  $("variant-select").addEventListener("change", (event) => {
    if (!selected || selected.type !== "imported") return;
    const old = selected;
    const replacement = createImportedInstance(event.target.value, old.name, old.slotX);
    sceneItems.splice(sceneItems.indexOf(replacement), 1);
    const index = sceneItems.indexOf(old);
    if (index >= 0) sceneItems.splice(index, 1, replacement);
    destroyCharacter(old);
    selectCharacter(replacement);
  });

  $("gravity-input").addEventListener("input", (event) => {
    worldGravity = Number(event.target.value);
    $("gravity-output").textContent = worldGravity.toFixed(2) + " m/s²";
    if (ragdollWorld) ragdollWorld.gravity = { x: 0, y: -worldGravity, z: 0 };
  });
  $("solver-input").addEventListener("input", (event) => {
    solverIterations = Number(event.target.value);
    $("solver-output").textContent = String(solverIterations);
    if (ragdollWorld) ragdollWorld.integrationParameters.numSolverIterations = solverIterations;
  });

  document.querySelectorAll(".inspector-tab").forEach((button) => {
    button.addEventListener("click", () => {
      currentTab = button.dataset.tab;
      renderInspector();
    });
  });

  $("credits-button").addEventListener("click", () => $("credits-dialog").showModal());
  $("close-credits").addEventListener("click", () => $("credits-dialog").close());
  $("export-glb").addEventListener("click", exportSelectedGLB);
  $("export-html").addEventListener("click", exportHTMLSandbox);
  $("export-json").addEventListener("click", exportDesignJSON);
}

function refreshUIForSource() {
  $("source-state").innerHTML = sourceScene
    ? '<div class="source-loaded"><b>' + escapeHtml(sourceFileName) + '</b><small>' + sourceVariants.length + ' appearance variants detected. Source file stays in this browser session.</small></div>'
    : '<div class="source-placeholder"><span>◇</span><b>No source model loaded</b><small>Import a GLB to use its mesh and materials as a reference.</small></div>';
  updateVariantMenu();
}

async function loadModelFile(file) {
  if (loading) return;
  if (!file.name.toLowerCase().endsWith(".glb")) {
    setStatus("Please select a self-contained .glb file", true);
    return;
  }
  loading = true;
  setStatus("Reading " + file.name);
  try {
    const buffer = await file.arrayBuffer();
    await loadModelBuffer(buffer, file.name, true);
  } catch (error) {
    console.error(error);
    setStatus("Model import failed: " + error.message, true);
  } finally {
    loading = false;
  }
}

async function loadModelBuffer(buffer, fileName, addInitialVariants = true) {
  $("loading-message").textContent = "Reading GLB materials and mesh hierarchy…";
  const loader = new GLTFLoader();
  const gltf = await new Promise((resolve, reject) => loader.parse(buffer, "", resolve, reject));

  sourceScene = gltf.scene;
  sourceBuffer = buffer.slice(0);
  sourceFileName = fileName || "Imported character.glb";
  sourceVariants = variantGroups(sourceScene).map((group) => ({
    name: group.name,
    label: group.name === "hero-default" ? "Default appearance" : group.name === "hero-dirty-beatup" ? "Beat-up appearance" : group.name
  }));

  if (!sourceVariants.length) {
    sourceVariants = [{ name: "Model", label: "Model" }];
  }

  refreshUIForSource();
  if (addInitialVariants) {
    const variants = sourceVariants.slice(0, 2);
    for (const variant of variants) {
      const label = variant.name === "hero-default"
        ? "Nathan Drake · Default"
        : variant.name === "hero-dirty-beatup"
          ? "Nathan Drake · Beat-up"
          : "Imported character";
      createImportedInstance(variant.name, label);
    }
  }

  if (sceneItems.length) selectCharacter(sceneItems[sceneItems.length - 1]);
  setStatus("Loaded " + sourceFileName);
  $("stage-loading").hidden = true;
}

function importEmbeddedSource() {
  const config = window.__MM_CHARACTER_EXPORT__;
  if (!config) return null;
  embeddedStart = true;
  return config;
}

function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function start() {
  $("loading-message").textContent = "Initializing 3D renderer…";
  initScene();
  addEventHandlers();
  try {
    $("loading-message").textContent = "Initializing articulated physics engine…";
    await RAPIER.init();
    $("loading-message").textContent = "Ready";
    const embedded = importEmbeddedSource();
    if (embedded?.mode === "blank") {
      const item = createBlankInstance(embedded.name || "Blank character", embedded.settings || DEFAULT_SETTINGS, 0);
      if (embedded.materials) {
        item.settings.skin = embedded.materials.skin || item.settings.skin;
        item.settings.clothes = embedded.materials.clothes || item.settings.clothes;
        item.settings.shoes = embedded.materials.shoes || item.settings.shoes;
        updatePartColors(item);
      }
      selectCharacter(item);
      $("stage-loading").hidden = true;
    } else if (embedded?.modelBase64) {
      await loadModelBuffer(decodeBase64(embedded.modelBase64), "exported-character.glb", true);
    } else {
      const item = createBlankInstance("Blank character", DEFAULT_SETTINGS, 0);
      selectCharacter(item);
      $("stage-loading").hidden = true;
    }
    updateToolbar();
    requestAnimationFrame(animate);
  } catch (error) {
    console.error(error);
    $("loading-message").textContent = "Initialization failed: " + error.message;
    setStatus(error.message, true);
  }
}

function animate(timestamp) {
  requestAnimationFrame(animate);
  if (!stageLastTime) stageLastTime = timestamp;
  const delta = Math.min((timestamp - stageLastTime) / 1000, 0.05);
  stageLastTime = timestamp;

  if (ragdollRunning && ragdollWorld && selected?.type === "blank") {
    stageAccumulator += delta;
    let steps = 0;
    while (stageAccumulator >= FIXED_DT && steps < 8) {
      ragdollWorld.timestep = FIXED_DT;
      ragdollWorld.step();
      stageAccumulator -= FIXED_DT;
      steps++;
    }
    if (steps >= 8) stageAccumulator = 0;
    syncRagdoll(selected);
  }

  controls.update();
  renderer.render(scene, camera);
}

function serializeBlankDesign(item) {
  return {
    name: item.name,
    mode: "blank",
    settings: { ...item.settings },
    materials: {
      skin: item.settings.skin,
      clothes: item.settings.clothes,
      shoes: item.settings.shoes
    },
    ragdoll: false
  };
}

function blobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function exportObjectGLB(item) {
  if (!item) throw new Error("Select a character first.");
  if (item.ragdoll) stopRagdoll(item, true);
  const root = item.root.clone(true);
  cloneMaterials(root);
  root.traverse((object) => {
    delete object.userData.characterId;
    delete object.userData.part;
  });
  if (item.type === "imported") {
    root.userData = {
      ...root.userData,
      attribution: "Uncharted Drake's Fortune Nathan Drake by Nightwolf014432. Uploader-provided license: CC BY-NC 4.0. The uploader states that underlying character rights belong to Naughty Dog; this attribution does not grant third-party IP rights."
    };
  }
  root.updateMatrixWorld(true);
  const exporter = new GLTFExporter();
  return await new Promise((resolve, reject) => {
    exporter.parse(
      root,
      (result) => result instanceof ArrayBuffer ? resolve(result) : reject(new Error("GLB export did not produce a binary buffer.")),
      (error) => reject(error),
      { binary: true, onlyVisible: true, trs: true }
    );
  });
}

async function exportSelectedGLB() {
  if (!selected) return;
  try {
    setStatus("Preparing GLB export…");
    const buffer = await exportObjectGLB(selected);
    blobDownload(new Blob([buffer], { type: "model/gltf-binary" }), slugify(selected.name) + ".glb");
    setStatus("GLB exported");
  } catch (error) {
    console.error(error);
    setStatus("GLB export failed: " + error.message, true);
  }
}

function slugify(value) {
  return String(value || "character").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "character";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

async function exportHTMLSandbox() {
  if (!selected) return;
  try {
    setStatus("Building standalone HTML sandbox…");
    let exportConfig;
    if (selected.type === "blank") {
      if (selected.ragdoll) stopRagdoll(selected, true);
      exportConfig = serializeBlankDesign(selected);
    } else {
      const buffer = await exportObjectGLB(selected);
      exportConfig = {
        mode: "imported",
        name: selected.name,
        modelBase64: arrayBufferToBase64(buffer),
        attribution: "Original model: Uncharted Drake's Fortune Nathan Drake by Nightwolf014432. Uploader-provided license: CC BY-NC 4.0. The Sketchfab uploader notes that the underlying character IP belongs to Naughty Dog. Check third-party rights before redistribution."
      };
    }

    let moduleSource = window.__MM_CHARACTER_STUDIO_SOURCE__;
    let styleSource = window.__MM_CHARACTER_STUDIO_STYLE__;
    let htmlTemplate = window.__MM_CHARACTER_STUDIO_TEMPLATE__;

    if (!moduleSource || !styleSource || !htmlTemplate) {
      const [moduleResponse, styleResponse, htmlResponse] = await Promise.all([
        fetch(import.meta.url),
        fetch(new URL("../character-studio.css", import.meta.url)),
        fetch(new URL("../character-studio.html", import.meta.url))
      ]);
      if (!moduleResponse.ok || !styleResponse.ok || !htmlResponse.ok) {
        throw new Error("Could not load the editor source files for standalone export.");
      }
      [moduleSource, styleSource, htmlTemplate] = await Promise.all([
        moduleResponse.text(),
        styleResponse.text(),
        htmlResponse.text()
      ]);
    }

    const embeddedState = '<script>window.__MM_CHARACTER_EXPORT__=' +
      JSON.stringify(exportConfig).replace(/</g, "\\u003c") + ';' +
      'window.__MM_CHARACTER_STUDIO_SOURCE__=' + JSON.stringify(moduleSource).replace(/</g, "\\u003c") + ';' +
      'window.__MM_CHARACTER_STUDIO_STYLE__=' + JSON.stringify(styleSource).replace(/</g, "\\u003c") + ';' +
      'window.__MM_CHARACTER_STUDIO_TEMPLATE__=' + JSON.stringify(htmlTemplate).replace(/</g, "\\u003c") +
      ';</script>';

    // Prevent HTML's raw-text parser from closing the inline module at a string literal.
    const safeModuleSource = moduleSource.replace(/<\/script/gi, "<\\/script");

    let standaloneHtml = htmlTemplate
      .replace('<title>Character Studio | MagnetsAndMeshes</title>', '<title>' + escapeHtml(selected.name) + ' | Character Sandbox</title>')
      .replace('<link rel="stylesheet" href="./character-studio.css">', '<style>\\n' + styleSource + '\\n</style>')
      .replace('<script type="module" src="./src/character-studio.js"></script>', embeddedState + '<script type="module">\\n' + safeModuleSource + '\\n</script>');

    if (standaloneHtml === htmlTemplate || standaloneHtml.includes('src="./src/character-studio.js"')) {
      throw new Error("Could not replace the editor entry points for standalone export.");
    }

    blobDownload(new Blob([standaloneHtml], { type: "text/html;charset=utf-8" }), slugify(selected.name) + "-sandbox.html");
    setStatus("Standalone HTML sandbox exported");
  } catch (error) {
    console.error(error);
    setStatus("HTML export failed: " + error.message, true);
  }
}

function exportDesignJSON() {
  if (!selected) return;
  let data;
  if (selected.type === "blank") {
    data = serializeBlankDesign(selected);
  } else {
    data = {
      mode: "imported",
      name: selected.name,
      sourceFile: selected.sourceName,
      variant: selected.variant,
      parts: selected.parts.map((part) => ({ name: part.name, visible: part.visible, color: part.color })),
      scale: selected.root.scale.toArray(),
      attribution: "Original model: Uncharted Drake's Fortune Nathan Drake by Nightwolf014432, uploader-provided CC BY-NC 4.0. Underlying game character rights are not granted by this attribution."
    };
  }
  blobDownload(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), slugify(selected.name) + "-design.json");
  setStatus("Design settings exported");
}

const exportButton = document.createElement("button");
exportButton.className = "button";
exportButton.id = "export-json";
exportButton.type = "button";
exportButton.textContent = "Export settings";
$("export-html").insertAdjacentElement("afterend", exportButton);

start().catch((error) => {
  console.error(error);
  setStatus(error.message || "Character studio failed to start", true);
});

import * as THREE from "three";

function signedVolume(a, b, c, d) {
  const ab = b.clone().sub(a);
  const ac = c.clone().sub(a);
  const ad = d.clone().sub(a);
  return ab.dot(ac.clone().cross(ad)) / 6;
}

function makeSurfaceIndices(n) {
  const idx = (x, y, z) => x + n * (y + n * z);
  const faces = [];
  const quad = (a, b, c, d) => {
    faces.push(a, b, c, a, c, d);
  };

  for (let x = 0; x < n - 1; x++) {
    for (let y = 0; y < n - 1; y++) {
      quad(idx(x, y, 0), idx(x + 1, y, 0), idx(x + 1, y + 1, 0), idx(x, y + 1, 0));
      quad(idx(x, y, n - 1), idx(x, y + 1, n - 1), idx(x + 1, y + 1, n - 1), idx(x + 1, y, n - 1));
    }
  }
  for (let x = 0; x < n - 1; x++) {
    for (let z = 0; z < n - 1; z++) {
      quad(idx(x, 0, z), idx(x, 0, z + 1), idx(x + 1, 0, z + 1), idx(x + 1, 0, z));
      quad(idx(x, n - 1, z), idx(x + 1, n - 1, z), idx(x + 1, n - 1, z + 1), idx(x, n - 1, z + 1));
    }
  }
  for (let y = 0; y < n - 1; y++) {
    for (let z = 0; z < n - 1; z++) {
      quad(idx(0, y, z), idx(0, y + 1, z), idx(0, y + 1, z + 1), idx(0, y, z + 1));
      quad(idx(n - 1, y, z), idx(n - 1, y, z + 1), idx(n - 1, y + 1, z + 1), idx(n - 1, y + 1, z));
    }
  }
  return faces;
}

function tetraGradient(a, b, c, d) {
  const ga = b.clone().sub(a);
  const gb = c.clone().sub(a);
  const gc = d.clone().sub(a);
  const gradB = gb.clone().cross(gc).multiplyScalar(1 / 6);
  const gradC = gc.clone().cross(ga).multiplyScalar(1 / 6);
  const gradD = ga.clone().cross(gb).multiplyScalar(1 / 6);
  const gradA = gradB.clone().add(gradC).add(gradD).negate();
  return [gradA, gradB, gradC, gradD];
}

export class SoftBody {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.id = options.id || "soft-" + Math.random().toString(36).slice(2, 8);
    this.resolution = options.resolution || 3;
    this.size = options.size || 0.62;
    this.mass = options.mass || 0.9;
    this.gravity = options.gravity === undefined ? 9.81 : options.gravity;
    this.restitution = options.restitution === undefined ? 0.12 : options.restitution;
    this.friction = options.friction === undefined ? 0.38 : options.friction;
    this.stretchCompliance = options.stretchCompliance || 0.0000035;
    this.volumeCompliance = options.volumeCompliance || 0.000000025;
    this.solverIterations = options.solverIterations || 7;
    this.nodes = [];
    this.distanceConstraints = [];
    this.volumeConstraints = [];
    this.mesh = null;
    this.geometry = null;
    this.disposed = false;
    this.build(options.position || new THREE.Vector3(0, 1.1, 0));
  }

  build(center) {
    const n = this.resolution;
    const half = this.size * 0.5;
    const spacing = this.size / (n - 1);
    const index = (x, y, z) => x + n * (y + n * z);

    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const position = new THREE.Vector3(
            center.x - half + x * spacing,
            center.y - half + y * spacing,
            center.z - half + z * spacing
          );
          this.nodes.push({
            position,
            previous: position.clone(),
            velocity: new THREE.Vector3(),
            inverseMass: 1 / (this.mass / (n * n * n))
          });
        }
      }
    }

    const seen = new Set();
    const addDistance = (a, b) => {
      const key = a < b ? a + ":" + b : b + ":" + a;
      if (seen.has(key)) return;
      seen.add(key);
      const rest = this.nodes[a].position.distanceTo(this.nodes[b].position);
      this.distanceConstraints.push({ a, b, rest, lambda: 0 });
    };

    const tetrahedra = [];
    for (let z = 0; z < n - 1; z++) {
      for (let y = 0; y < n - 1; y++) {
        for (let x = 0; x < n - 1; x++) {
          const v000 = index(x, y, z);
          const v100 = index(x + 1, y, z);
          const v010 = index(x, y + 1, z);
          const v110 = index(x + 1, y + 1, z);
          const v001 = index(x, y, z + 1);
          const v101 = index(x + 1, y, z + 1);
          const v011 = index(x, y + 1, z + 1);
          const v111 = index(x + 1, y + 1, z + 1);
          const cellTets = [
            [v000, v100, v110, v111],
            [v000, v110, v010, v111],
            [v000, v010, v011, v111],
            [v000, v011, v001, v111],
            [v000, v001, v101, v111],
            [v000, v101, v100, v111]
          ];

          for (const tet of cellTets) {
            tetrahedra.push(tet);
            for (let a = 0; a < 4; a++) {
              for (let b = a + 1; b < 4; b++) addDistance(tet[a], tet[b]);
            }
          }
        }
      }
    }

    for (const tet of tetrahedra) {
      const a = this.nodes[tet[0]].position;
      const b = this.nodes[tet[1]].position;
      const c = this.nodes[tet[2]].position;
      const d = this.nodes[tet[3]].position;
      this.volumeConstraints.push({
        ids: tet,
        rest: signedVolume(a, b, c, d),
        lambda: 0
      });
    }

    this.geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(this.nodes.length * 3);
    for (let i = 0; i < this.nodes.length; i++) {
      const p = this.nodes[i].position;
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
    }
    this.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.geometry.setIndex(makeSurfaceIndices(n));
    this.geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      color: 0x6f91a5,
      roughness: 0.78,
      metalness: 0.04,
      side: THREE.DoubleSide
    });
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.userData.softBody = this;
    scene.add(this.mesh);
  }

  solveDistance(constraint, alpha) {
    const a = this.nodes[constraint.a];
    const b = this.nodes[constraint.b];
    const delta = a.position.clone().sub(b.position);
    const length = delta.length();
    if (length < 1e-9) return;
    const c = length - constraint.rest;
    const direction = delta.multiplyScalar(1 / length);
    const wa = a.inverseMass;
    const wb = b.inverseMass;
    const denominator = wa + wb + alpha;
    if (denominator <= 0) return;
    const dlambda = -(c + alpha * constraint.lambda) / denominator;
    constraint.lambda += dlambda;
    a.position.addScaledVector(direction, wa * dlambda);
    b.position.addScaledVector(direction, -wb * dlambda);
  }

  solveVolume(constraint, alpha) {
    const ids = constraint.ids;
    const a = this.nodes[ids[0]];
    const b = this.nodes[ids[1]];
    const c = this.nodes[ids[2]];
    const d = this.nodes[ids[3]];
    const gradients = tetraGradient(a.position, b.position, c.position, d.position);
    const current = signedVolume(a.position, b.position, c.position, d.position);
    const error = current - constraint.rest;
    let denominator = alpha;
    for (let i = 0; i < 4; i++) {
      denominator += this.nodes[ids[i]].inverseMass * gradients[i].lengthSq();
    }
    if (denominator <= 0) return;
    const dlambda = -(error + alpha * constraint.lambda) / denominator;
    constraint.lambda += dlambda;
    for (let i = 0; i < 4; i++) {
      const node = this.nodes[ids[i]];
      node.position.addScaledVector(gradients[i], node.inverseMass * dlambda);
    }
  }

  step(dt, gravity = this.gravity) {
    if (this.disposed) return;
    for (const node of this.nodes) {
      node.previous.copy(node.position);
      node.velocity.y -= gravity * dt;
      node.position.addScaledVector(node.velocity, dt);
    }

    for (const constraint of this.distanceConstraints) constraint.lambda = 0;
    for (const constraint of this.volumeConstraints) constraint.lambda = 0;

    const alphaDistance = this.stretchCompliance / (dt * dt);
    const alphaVolume = this.volumeCompliance / (dt * dt);
    for (let iteration = 0; iteration < this.solverIterations; iteration++) {
      for (const constraint of this.distanceConstraints) this.solveDistance(constraint, alphaDistance);
      for (const constraint of this.volumeConstraints) this.solveVolume(constraint, alphaVolume);

      for (const node of this.nodes) {
        const floorRadius = 0.018;
        if (node.position.y < floorRadius) node.position.y = floorRadius;
      }
    }

    const damping = 0.997;
    for (const node of this.nodes) {
      node.velocity.subVectors(node.position, node.previous).multiplyScalar(1 / dt);
      node.velocity.multiplyScalar(damping);
      if (node.position.y <= 0.018 && node.velocity.y < 0) {
        node.velocity.y = -node.velocity.y * this.restitution;
        node.velocity.x *= 1 - this.friction;
        node.velocity.z *= 1 - this.friction;
      }
    }

    const positions = this.geometry.attributes.position.array;
    for (let i = 0; i < this.nodes.length; i++) {
      const p = this.nodes[i].position;
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }

  reset(center) {
    const half = this.size * 0.5;
    const n = this.resolution;
    const spacing = this.size / (n - 1);
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const node = this.nodes[x + n * (y + n * z)];
          node.position.set(center.x - half + x * spacing, center.y - half + y * spacing, center.z - half + z * spacing);
          node.previous.copy(node.position);
          node.velocity.set(0, 0, 0);
        }
      }
    }
    for (const c of this.distanceConstraints) c.lambda = 0;
    for (const c of this.volumeConstraints) c.lambda = 0;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.mesh.material.dispose();
  }
}

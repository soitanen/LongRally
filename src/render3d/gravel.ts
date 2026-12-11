import * as THREE from 'three';

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number;
  maxLife: number;
  size: number;
}

/** Voxel gravel thrown out from under slipping wheels. */
export class GravelSystem {
  readonly mesh: THREE.InstancedMesh;
  readonly particles: Particle[] = [];
  private max = 900;
  private matrix = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private scale = new THREE.Vector3();
  private pos = new THREE.Vector3();
  private color = new THREE.Color();

  constructor() {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 3), 3);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < this.max; i++) {
      this.matrix.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(i, this.matrix);
    }
  }

  reset(): void {
    this.particles.length = 0;
    for (let i = 0; i < this.max; i++) {
      this.matrix.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    size: number, life: number, color: THREE.Color,
  ): void {
    if (this.particles.length >= this.max) this.particles.shift();
    this.particles.push({ x, y, z, vx, vy, vz, life, maxLife: life, size });
    const index = this.particles.length - 1;
    this.color.copy(color);
    this.mesh.setColorAt(index, this.color);
  }

  update(dt: number, groundAt: (x: number, y: number) => number): void {
    const write = Math.min(this.particles.length, this.max);
    for (let i = 0; i < write; i++) {
      const p = this.particles[i];
      p.life -= dt;
      p.vy -= 9.81 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const ground = groundAt(p.x, -p.z);
      if (p.y < ground + 0.02) {
        p.y = ground + 0.02;
        p.vy = Math.abs(p.vy) * 0.25;
        p.vx *= 0.6;
        p.vz *= 0.6;
      }
      const fade = Math.max(0, Math.min(1, p.life / p.maxLife));
      const s = p.size * (0.4 + fade * 0.6);
      this.pos.set(p.x, p.y, p.z);
      this.scale.set(s, s, s);
      this.matrix.compose(this.pos, this.quat, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    for (let i = write; i < this.max; i++) {
      this.matrix.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    let i = this.particles.length - 1;
    while (i >= 0) {
      if (this.particles[i].life <= 0) this.particles.splice(i, 1);
      i--;
    }
  }
}

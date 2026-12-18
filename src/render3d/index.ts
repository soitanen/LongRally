import * as THREE from 'three';
import type { Track, DrivingSurface } from '../track';
import type { Camera } from '../camera';
import type { CarModel } from '../carModel';
import type { CarState } from '../physics';
import { debugVehicle } from '../physics';
import { clamp } from '../math';
import {
  buildTerrainMesh,
  buildTerrainPatches,
  buildRoadRibbon,
  buildTrees,
  buildProps,
  buildStageSigns,
  buildTerrainWire,
  createTerrainMaterial,
  buildGroundTextures,
  disposeGroundTextures,
  terrainHeightAt,
  updateTerrainRegionMesh,
  type GroundTextures,
} from './meshes';
import { buildCarMesh, animateWheels, type CarMesh } from './carMesh';
import { GravelSystem } from './gravel';

export interface RenderTrafficCar {
  x: number;
  y: number;
  z: number;
  heading: number;
  steer: number;
  brake: number;
  color: string;
  name: string;
  model?: CarModel;
}

export interface RenderScene {
  car: CarState;
  camera: Camera;
  centerIndex: number;
  surface: DrivingSurface;
  onRoad: boolean;
  throttle: number;
  brake: number;
  handbrake: boolean;
  ghost: any;
  traffic?: RenderTrafficCar[];
  time: number;
  carModel?: CarModel;
}

/** Three.js/WebGL renderer. Public API matches the old Canvas renderer. */
export class Renderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private track: Track | null = null;
  private world: THREE.Group | null = null;
  private car: CarMesh | null = null;
  private carModel: CarModel | undefined;
  private traffic = new Map<number, { mesh: CarMesh; key: string }>();
  private ghost: CarMesh | null = null;
  private gravel = new GravelSystem();
  private emitAcc = 0;
  private lastTime = 0;
  private grid: THREE.LineSegments | null = null;
  private gridVisible = false;
  private hoverMarker: THREE.Mesh | null = null;
  private propsGroup: THREE.Group | null = null;
  private terrainMesh: THREE.Mesh | null = null;
  private patchGroup: THREE.Group | null = null;
  private roadGroup: THREE.Group | null = null;
  private groundTextures: GroundTextures | null = null;
  private terrainMaterial: THREE.MeshStandardMaterial | null = null;
  private currentTrack: Track | null = null;
  private selectionBox: THREE.LineSegments | null = null;
  private resizeToCanvas: boolean;

  constructor(canvas: HTMLCanvasElement, options: { resizeToCanvas?: boolean } = {}) {
    this.resizeToCanvas = options.resizeToCanvas ?? false;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.background = new THREE.Color(0xbfd4e6);
    this.scene.fog = new THREE.Fog(0xbfd4e6, 220, 900);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.25, 2000);

    const hemi = new THREE.HemisphereLight(0xcfe5ff, 0x3a3a28, 1.1);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(80, 120, -60);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 400;
    sun.shadow.camera.left = -90;
    sun.shadow.camera.right = 90;
    sun.shadow.camera.top = 90;
    sun.shadow.camera.bottom = -90;
    this.scene.add(sun);
    this.scene.add(this.gravel.mesh);

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private resize(): void {
    const w = this.resizeToCanvas ? this.renderer.domElement.clientWidth : window.innerWidth;
    const h = this.resizeToCanvas ? this.renderer.domElement.clientHeight : window.innerHeight;
    if (w < 1 || h < 1) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Editor: resize after the canvas CSS size changes. */
  resizeNow(): void {
    this.resize();
  }

  /** Editor: free-flying camera helpers. */
  setFreeCamera(pos: { x: number; y: number; z: number }, yaw: number, pitch: number): void {
    this.camera.position.set(pos.x, pos.y, pos.z);
    const target = new THREE.Vector3(
      pos.x + Math.cos(pitch) * Math.cos(yaw),
      pos.y + Math.sin(pitch),
      pos.z + Math.cos(pitch) * Math.sin(yaw),
    );
    this.camera.lookAt(target);
  }

  setGridVisible(visible: boolean): void {
    this.gridVisible = visible;
    if (this.grid) this.grid.visible = visible;
  }

  /** Replace the wire grid with the editor's actual DEM nodes (world metres). */
  setEditorGrid(segments: number[]): void {
    if (!this.world) return;
    if (this.grid) {
      this.world.remove(this.grid);
      this.grid.geometry.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
    this.grid = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.42, depthTest: false }),
    );
    this.grid.renderOrder = 998;
    this.grid.visible = this.gridVisible;
    this.world.add(this.grid);
  }

  /** Editor: highlight the DEM node currently under the cursor. */
  setHoveredNode(pos: { x: number; y: number; z: number } | null): void {
    if (!this.hoverMarker) {
      const geo = new THREE.TorusGeometry(1.6, 0.18, 6, 16);
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
      this.hoverMarker = new THREE.Mesh(geo, mat);
      this.hoverMarker.renderOrder = 999;
      this.scene.add(this.hoverMarker);
    }
    this.hoverMarker.visible = Boolean(pos);
    if (pos) {
      this.hoverMarker.position.set(pos.x, pos.y + 0.35, pos.z);
      this.hoverMarker.rotation.x = -Math.PI / 2;
    }
  }

  renderFree(): void {
    this.renderer.render(this.scene, this.camera);
  }

  /** Editor: pick a placed prop instance; returns its index in track.props. */
  pickProp(nx: number, ny: number): number | null {
    if (!this.world) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    let best: { index: number; distance: number } | null = null;
    this.world.traverse((obj) => {
      const mesh = obj as THREE.InstancedMesh;
      const indices = mesh.userData?.propIndices as number[] | undefined;
      if (!mesh.isInstancedMesh || !indices) return;
      const hit = ray.intersectObject(mesh, false)[0];
      if (!hit || hit.instanceId === undefined) return;
      const index = indices[hit.instanceId];
      if (index !== undefined && (!best || hit.distance < best.distance)) {
        best = { index, distance: hit.distance };
      }
    });
    return best ? (best as { index: number }).index : null;
  }

  /** Editor: raycast the terrain under a normalised device coordinate. */
  pickGround(nx: number, ny: number): { x: number; y: number } | null {
    const terrain = this.world?.children[0] as THREE.Mesh | undefined;
    if (!terrain) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    const hit = ray.intersectObject(terrain, false)[0];
    if (!hit) return null;
    // three (x, height, z) -> game metres (x, y), then editor pixels.
    return { x: hit.point.x, y: hit.point.z };
  }

  private disposeGroup(group: THREE.Object3D): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const material = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => materials.add(m));
      else if (material) materials.add(material);
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => {
      if (m.userData?.shared) return;
      const map = (m as THREE.MeshBasicMaterial).map;
      if (map) map.dispose();
      m.dispose();
    });
  }

  private disposeGround(): void {
    disposeGroundTextures(this.groundTextures);
    this.groundTextures = null;
    this.terrainMaterial?.dispose();
    this.terrainMaterial = null;
    this.terrainMesh = null;
    this.patchGroup = null;
    this.roadGroup = null;
  }

  setTrack(track: Track): void {
    this.track = track;
    if (this.world) {
      this.scene.remove(this.world);
      this.disposeGroup(this.world);
    }
    this.disposeGround();
    this.currentTrack = track;
    this.world = new THREE.Group();
    const anisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    this.groundTextures = buildGroundTextures(anisotropy);
    this.terrainMaterial = createTerrainMaterial(this.groundTextures);
    this.terrainMesh = buildTerrainMesh(track, this.terrainMaterial);
    this.world.add(this.terrainMesh);
    this.patchGroup = buildTerrainPatches(track, this.terrainMaterial);
    this.world.add(this.patchGroup);
    this.roadGroup = buildRoadRibbon(track, this.groundTextures);
    this.world.add(this.roadGroup);
    this.world.add(buildTrees(track));
    this.propsGroup = buildProps(track);
    this.world.add(this.propsGroup);
    this.world.add(buildStageSigns(track));
    this.grid = buildTerrainWire(track);
    this.grid.visible = this.gridVisible;
    this.world.add(this.grid);
    this.scene.add(this.world);
    this.gravel.reset();
    this.traffic.clear();
  }

  /** Editor: patch terrain after a relief node moved (cells in the rectangle). */
  updateTerrainRegion(c0: number, c1: number, r0: number, r1: number): void {
    if (!this.currentTrack || !this.terrainMesh) return;
    updateTerrainRegionMesh(this.terrainMesh, this.currentTrack, c0, c1, r0, r1);
  }

  /** Editor: rebuild the small refined-patch meshes after a fine-grid drag. */
  updateTerrainPatches(): void {
    if (!this.currentTrack || !this.world) return;
    if (this.patchGroup) {
      this.world.remove(this.patchGroup);
      this.disposeGroup(this.patchGroup);
    }
    if (!this.terrainMaterial) return;
    this.patchGroup = buildTerrainPatches(this.currentTrack, this.terrainMaterial);
    this.world.add(this.patchGroup);
  }

  /** Editor: wireframe marker around the currently selected prop. */
  setSelectedProp(props: Track['props'], index: number | null): void {
    if (!this.scene) return;
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.geometry.dispose();
      this.selectionBox = null;
    }
    if (index === null || !props[index] || !this.currentTrack) return;
    const p = props[index];
    const h = terrainHeightAt(this.currentTrack, p.x, p.y);
    const s = Math.max(0.5, p.size);
    const sx = s * (p.scaleX ?? 1) * (p.kind === 'house' ? 4 : 3);
    const sy = s * (p.scaleY ?? 1) * (p.kind === 'house' ? 7 : p.kind === 'spectator' ? 2.5 : 2.5);
    const sz = s * (p.scaleZ ?? 1) * (p.kind === 'house' ? 3.5 : 2.5);
    const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sx, sy, sz));
    const box = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffcc33 }));
    box.position.set(p.x, h + sy / 2, p.y);
    box.rotation.y = -(p.heading ?? 0);
    this.selectionBox = box;
    this.scene.add(box);
  }

  /** Fast path for the editor: rebuild only placed objects, keep terrain/trees. */
  updateProps(props: Track['props']): void {
    if (!this.world || !this.currentTrack) return;
    if (this.propsGroup) {
      this.world.remove(this.propsGroup);
      this.disposeGroup(this.propsGroup);
    }
    this.propsGroup = buildProps({ ...this.currentTrack, props });
    this.world.add(this.propsGroup);
  }

  resetEffects(): void {
    this.gravel.reset();
  }

  /** Diagnostic: world/camera info for debugging invisible scenes. */
  worldInfo(): unknown {
    return {
      track: !!this.track,
      children: this.world ? this.world.children.length : 0,
      camera: this.camera.position.toArray(),
      far: this.camera.far,
      gridSegments: this.grid ? this.grid.geometry.getAttribute('position')?.count ?? 0 : 0,
      gridVisible: this.grid?.visible ?? false,
    };
  }

  /** Diagnostic: live gravel particle count. */
  get gravelCount(): number {
    return this.gravel.particles.length;
  }

  /** Diagnostic: wheel slip data used by the gravel emitter. */
  gravelDebug(car: CarState): unknown {
    const v = debugVehicle(car);
    if (!v) return null;
    return (v as any).wheels.map((w: any) => ({
      slip: w.wheel.slipRatio,
      spin: w.wheel.isSpinning,
      lock: w.wheel.isLocked,
      hold: w.wheel.isHolding,
      grounded: w.grounded,
      fwd: w.wheel.forwardSpeed,
      x: w.worldX,
      y: w.worldY,
    }));
  }

  private ensureCar(model: CarModel | undefined): void {
    if (this.car && this.carModel === model) return;
    if (this.car) this.scene.remove(this.car.group);
    this.carModel = model;
    this.car = buildCarMesh(model);
    this.car.group.traverse((obj) => { obj.castShadow = true; });
    this.scene.add(this.car.group);
  }

  private ensureGhost(): void {
    if (this.ghost) return;
    this.ghost = buildCarMesh(this.carModel, true);
    this.scene.add(this.ghost.group);
  }

  private spawnGravelFromCar(car: CarState, dt: number): void {
    const v = debugVehicle(car);
    if (!v) return;
    const speed = Math.hypot(car.vx, car.vy);
    const color = new THREE.Color();
    for (const w of (v as any).wheels) {
      const slip = Math.abs(w.wheel.slipRatio);
      const spinning = w.wheel.isSpinning || w.wheel.isLocked || w.wheel.isHolding;
      // Slip speed at the contact patch; a locked wheel has zero angular
      // velocity but still tears gravel out of the surface.
      const slipSpeed = slip * Math.max(1, Math.abs(w.wheel.forwardSpeed));
      if (!w.grounded || !spinning || slipSpeed < 0.5) continue;
      const rate = Math.min(140, 25 + slip * 80) * dt;
      this.emitAcc += rate;
      if (this.emitAcc < 1) continue;
      this.emitAcc -= 1;
      const gx = w.worldX;
      const gy = w.worldY;
      const gz = w.groundSample?.height ?? terrainHeightAt(this.track!, gx, gy);
      const backX = -car.vx * 0.35 + (Math.random() - 0.5) * 1.2;
      const backY = -car.vy * 0.35 + (Math.random() - 0.5) * 1.2;
      const up = 1.2 + Math.random() * 3.2;
      color.setHSL(0.10 + Math.random() * 0.03, 0.35, 0.35 + Math.random() * 0.2);
      this.gravel.spawn(
        gx + (Math.random() - 0.5) * 0.15,
        gz + 0.06,
        gy + (Math.random() - 0.5) * 0.15,
        backX, up, backY,
        0.05 + Math.random() * 0.08,
        0.6 + Math.random() * 0.9,
        color,
      );
    }
  }

  update(dt: number, car: CarState, _query?: unknown, surface?: DrivingSurface, _onRoad?: boolean): void {
    // Tarmac has no loose gravel to throw up.
    if (surface === 'tarmac') return;
    this.spawnGravelFromCar(car, dt);
  }

  private applyPose(group: THREE.Group, x: number, y: number, z: number, heading: number, pitch = 0, roll = 0): void {
    // threeZ = gameY (screen-right), so the game's right-handed yaw becomes
    // a negative rotation around three's Y axis.
    group.position.set(x, z, y);
    group.rotation.order = 'YXZ';
    group.rotation.y = -heading;
    group.rotation.x = -roll;
    group.rotation.z = pitch;
  }

  /** Local hood/dash camera point for the current car (from car.json or model size). */
  private carCameraPoint(model: CarModel | undefined, mode: number): { x: number; y: number; z: number } {
    const dims = model?.dimensions;
    const length = dims?.length ?? 4.3;
    const height = dims?.height ?? 1.45;
    const fallbackHood = { x: length * 0.23, y: 0, z: height * 0.78 };
    const fallbackDash = { x: length * 0.11, y: 0, z: height * 0.80 };
    const cams = model?.cameras;
    return mode === 2 ? (cams?.hood ?? fallbackHood) : (cams?.dash ?? fallbackDash);
  }

  private updateCamera(scene: RenderScene): void {
    const cam = scene.camera;
    const mode = clamp(cam.mode | 0, 0, 3);
    const fov = clamp(cam.fovs?.[mode] ?? 60, 35, 110);
    if (cam.replay) {
      if (this.camera.fov !== 65) {
        this.camera.fov = 65;
        this.camera.updateProjectionMatrix();
      }
      this.camera.up.set(0, 1, 0);
      this.camera.position.set(cam.replay.pos.x, cam.replay.pos.y, cam.replay.pos.z);
      this.camera.lookAt(cam.replay.look.x, cam.replay.look.y, cam.replay.look.z);
      return;
    }
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (mode >= 2) {
      // Hood / dash cameras are rigidly attached to the car: local anchor
      // rotated by heading, pitch and roll, looking along the car's own nose.
      const c = scene.car;
      const p = this.carCameraPoint(scene.carModel, mode);
      const pose = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(-(c.roll || 0), -(c.heading || 0), c.pitch || 0, 'YXZ'),
      );
      const offset = new THREE.Vector3(p.x, p.z, p.y).applyQuaternion(pose);
      const pos = new THREE.Vector3(c.x, c.z, c.y).add(offset);
      const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(pose);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(pose);
      this.camera.position.copy(pos);
      this.camera.up.copy(up);
      this.camera.lookAt(pos.clone().add(forward));
      return;
    }

    this.camera.up.set(0, 1, 0);
    const forward = new THREE.Vector3(Math.cos(cam.viewHeading), 0, Math.sin(cam.viewHeading));
    const up = new THREE.Vector3(0, 1, 0);
    const focus = new THREE.Vector3(cam.x, cam.z, cam.y);
    const scale = mode === 1 ? 1.8 : 1;
    const pos = focus.clone()
      .addScaledVector(forward, -cam.distance * scale)
      .addScaledVector(up, cam.height * (mode === 1 ? 2 : 1));
    this.camera.position.copy(pos);
    const target = focus.clone()
      .addScaledVector(forward, cam.lookAhead * scale)
      .addScaledVector(up, 0.8);
    this.camera.lookAt(target);
  }

  draw(scene: RenderScene): void {
    const dt = Math.min(0.1, Math.max(0, scene.time - this.lastTime));
    this.lastTime = scene.time;

    this.ensureCar(scene.carModel);
    if (this.car) {
      const c = scene.car;
      const carZ = Number.isFinite(c.z)
        ? c.z
        : this.track ? terrainHeightAt(this.track, c.x, c.y) : 0;
      // Rigid hood/dash cameras have no modelled interior; hide the exterior
      // shell in those views so body panels never clip into the near plane.
      this.car.group.visible = Boolean(scene.camera.replay) || scene.camera.mode < 2;
      this.applyPose(this.car.group, c.x, c.y, carZ, c.heading, c.pitch, c.roll);
      animateWheels(this.car.wheels, c.steer, Math.hypot(c.vx, c.vy), dt);
    }

    const traffic = scene.traffic ?? [];
    const used = new Set<number>();
    for (let i = 0; i < traffic.length; i++) {
      const t = traffic[i];
      used.add(i);
      const key = `${t.name}|${t.color}`;
      let entry = this.traffic.get(i);
      if (!entry || entry.key !== key) {
        if (entry) this.scene.remove(entry.mesh.group);
        const mesh = buildCarMesh(t.model, false, t.color);
        mesh.group.traverse((obj) => { obj.castShadow = true; });
        this.scene.add(mesh.group);
        entry = { mesh, key };
        this.traffic.set(i, entry);
      }
      this.applyPose(entry.mesh.group, t.x, t.y, t.z, t.heading);
      animateWheels(entry.mesh.wheels, t.steer, 0, dt);
    }
    for (const [i, entry] of this.traffic) {
      if (!used.has(i)) {
        this.scene.remove(entry.mesh.group);
        this.traffic.delete(i);
      }
    }

    if (scene.ghost) {
      this.ensureGhost();
      const g = scene.ghost;
      this.ghost!.group.visible = true;
      this.applyPose(this.ghost!.group, g.x, g.y, g.z ?? terrainHeightAt(this.track!, g.x, g.y), g.heading);
    } else if (this.ghost) {
      this.ghost.group.visible = false;
    }

    if (this.track) this.gravel.update(dt, (x, y) => terrainHeightAt(this.track!, x, y));
    this.updateCamera(scene);
    this.renderer.render(this.scene, this.camera);
  }
}

import * as THREE from "three";
import type { EmotionType } from "../../shared/types/index";

export interface WireframeRenderParams {
  t: number;
  blink: number;
  headRot: number;
  headX: number;
  headY: number;
  eyeLookX: number;
  eyeLookY: number;
  talkMix: number;
  happyMix: number;
  emotion: EmotionType;
  hue1: number;
  hue2: number;
  mouth: { volume: number; aa: number; ih: number; ou: number; ee: number; oh: number };
}

/**
 * Hardware-accelerated Three.js 3D Wireframe Hologram Face for Nika.
 * Renders onto an offscreen WebGL canvas that Nika2DAvatar composites at 60 FPS.
 */
export class NikaWireframeRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly headGroup: THREE.Group;

  private readonly faceWireMat: THREE.LineBasicMaterial;
  private readonly hairWireMat: THREE.LineBasicMaterial;
  private readonly headphoneMat: THREE.MeshBasicMaterial;
  private readonly eyeMat: THREE.MeshBasicMaterial;
  private readonly browMat: THREE.LineBasicMaterial;
  private readonly lipMat: THREE.LineBasicMaterial;

  private readonly leftEyeGroup: THREE.Group;
  private readonly rightEyeGroup: THREE.Group;
  private readonly leftPupil: THREE.Mesh;
  private readonly rightPupil: THREE.Mesh;
  private readonly leftBrow: THREE.Line;
  private readonly rightBrow: THREE.Line;
  private readonly upperLip: THREE.Line;
  private readonly lowerLip: THREE.Line;
  private readonly innerMouthMesh: THREE.Mesh;

  private disposed = false;

  constructor(width = 480, height = 560) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance"
    });
    this.renderer.setSize(width, height, false);
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 30);
    this.camera.position.set(0, 0.04, 4.35);

    this.headGroup = new THREE.Group();
    this.scene.add(this.headGroup);

    this.faceWireMat = new THREE.LineBasicMaterial({
      color: 0xe879f9,
      transparent: true,
      opacity: 0.78
    });
    this.hairWireMat = new THREE.LineBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.85
    });
    this.headphoneMat = new THREE.MeshBasicMaterial({
      color: 0xf0abfc,
      transparent: true,
      opacity: 0.92
    });
    this.eyeMat = new THREE.MeshBasicMaterial({
      color: 0xf472b6,
      transparent: true,
      opacity: 0.98
    });
    this.browMat = new THREE.LineBasicMaterial({
      color: 0xfdf4ff,
      transparent: true,
      opacity: 0.9
    });
    this.lipMat = new THREE.LineBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.96
    });

    // 1. Sculpted 3D Anime-Female Face Mesh (triangulated wireframe + dark inner occlusion)
    const faceGeo = this.buildFaceGeometry();
    const innerOcclusion = new THREE.Mesh(
      faceGeo,
      new THREE.MeshBasicMaterial({
        color: 0x0b051a,
        transparent: true,
        opacity: 0.84,
        side: THREE.FrontSide
      })
    );
    innerOcclusion.scale.set(0.985, 0.985, 0.985);
    this.headGroup.add(innerOcclusion);

    const faceWire = new THREE.LineSegments(new THREE.WireframeGeometry(faceGeo), this.faceWireMat);
    this.headGroup.add(faceWire);

    // 2. Signature Nika Glowing Headphones (Headband arc + Dual Earcups)
    const bandGeo = new THREE.TorusGeometry(1.06, 0.065, 10, 40, Math.PI * 1.12);
    const bandMesh = new THREE.Mesh(bandGeo, this.headphoneMat);
    bandMesh.position.set(0, 0.14, 0.02);
    bandMesh.rotation.z = -Math.PI * 0.06;
    this.headGroup.add(bandMesh);

    const cupGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.16, 18);
    const leftCup = new THREE.Mesh(cupGeo, this.headphoneMat);
    leftCup.rotation.z = Math.PI * 0.5;
    leftCup.position.set(-1.05, 0.02, 0.02);
    this.headGroup.add(leftCup);

    const rightCup = new THREE.Mesh(cupGeo, this.headphoneMat);
    rightCup.rotation.z = Math.PI * 0.5;
    rightCup.position.set(1.05, 0.02, 0.02);
    this.headGroup.add(rightCup);

    // 3. Hair / Side-locks & Bangs Wireframe Silhouette
    const hairGeo = this.buildHairGeometry();
    const hairWire = new THREE.LineSegments(new THREE.WireframeGeometry(hairGeo), this.hairWireMat);
    this.headGroup.add(hairWire);

    // 4. Glowing Anime Eyes + Brows
    this.leftEyeGroup = new THREE.Group();
    this.leftEyeGroup.position.set(-0.34, 0.11, 0.87);
    this.rightEyeGroup = new THREE.Group();
    this.rightEyeGroup.position.set(0.34, 0.11, 0.87);

    const eyeRingGeo = new THREE.RingGeometry(0.115, 0.145, 24);
    const leftEyeRing = new THREE.Mesh(eyeRingGeo, this.eyeMat);
    leftEyeRing.scale.set(1.22, 0.82, 1);
    const rightEyeRing = new THREE.Mesh(eyeRingGeo, this.eyeMat);
    rightEyeRing.scale.set(1.22, 0.82, 1);

    const pupilGeo = new THREE.CircleGeometry(0.068, 20);
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.96 });
    this.leftPupil = new THREE.Mesh(pupilGeo, pupilMat);
    this.leftPupil.position.z = 0.01;
    this.rightPupil = new THREE.Mesh(pupilGeo, pupilMat);
    this.rightPupil.position.z = 0.01;

    this.leftEyeGroup.add(leftEyeRing, this.leftPupil);
    this.rightEyeGroup.add(rightEyeRing, this.rightPupil);
    this.headGroup.add(this.leftEyeGroup, this.rightEyeGroup);

    this.leftBrow = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.5, 0.3, 0.86),
        new THREE.Vector3(-0.34, 0.35, 0.9),
        new THREE.Vector3(-0.18, 0.31, 0.88)
      ]),
      this.browMat
    );
    this.rightBrow = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0.18, 0.31, 0.88),
        new THREE.Vector3(0.34, 0.35, 0.9),
        new THREE.Vector3(0.5, 0.3, 0.86)
      ]),
      this.browMat
    );
    this.headGroup.add(this.leftBrow, this.rightBrow);

    // 5. Lip-sync 3D Mouth
    const upperPts = Array.from({ length: 13 }, () => new THREE.Vector3());
    const lowerPts = Array.from({ length: 13 }, () => new THREE.Vector3());
    this.upperLip = new THREE.Line(new THREE.BufferGeometry().setFromPoints(upperPts), this.lipMat);
    this.lowerLip = new THREE.Line(new THREE.BufferGeometry().setFromPoints(lowerPts), this.lipMat);
    this.innerMouthMesh = new THREE.Mesh(
      new THREE.CircleGeometry(0.16, 20),
      new THREE.MeshBasicMaterial({ color: 0xfb7185, transparent: true, opacity: 0.75 })
    );
    this.innerMouthMesh.position.set(0, -0.42, 0.85);
    this.headGroup.add(this.upperLip, this.lowerLip, this.innerMouthMesh);
  }

  private buildFaceGeometry(): THREE.BufferGeometry {
    const cols = 22;
    const rows = 22;
    const positions: number[] = [];
    const indices: number[] = [];

    for (let r = 0; r <= rows; r++) {
      const v = (r / rows) * 2 - 1; // -1 (chin) to +1 (crown)
      for (let c = 0; c <= cols; c++) {
        const u = (c / cols) * 2 - 1; // -1 (left) to +1 (right)
        // Taper jawline smoothly toward chin while keeping cheeks full
        const jawTaper = v < -0.15 ? 1 - Math.pow((-0.15 - v) / 0.85, 1.55) * 0.62 : 1;
        const crownTaper = v > 0.45 ? 1 - Math.pow((v - 0.45) / 0.55, 1.8) * 0.35 : 1;
        const x = u * 0.88 * jawTaper * crownTaper;
        const y = v * 1.04;

        // Base ellipsoid depth
        const r2 = Math.min(1, u * u * 0.75 + v * v * 0.65);
        let z = Math.sqrt(Math.max(0.02, 1 - r2)) * 0.94;

        // Nose bridge & tip
        const noseDistU = Math.abs(u) / 0.14;
        if (noseDistU < 1 && v > -0.24 && v < 0.22) {
          const noseRidge = (1 - noseDistU * noseDistU) * Math.sin(((v + 0.24) / 0.46) * Math.PI);
          z += noseRidge * 0.18;
        }

        // Gentle eye socket hollows
        const eyeDistL = Math.hypot((u + 0.38) / 0.22, (v - 0.1) / 0.16);
        const eyeDistR = Math.hypot((u - 0.38) / 0.22, (v - 0.1) / 0.16);
        if (eyeDistL < 1) z -= (1 - eyeDistL * eyeDistL) * 0.08;
        if (eyeDistR < 1) z -= (1 - eyeDistR * eyeDistR) * 0.08;

        // Cheekbone highlight
        const cheekL = Math.hypot((u + 0.48) / 0.26, (v + 0.08) / 0.2);
        const cheekR = Math.hypot((u - 0.48) / 0.26, (v + 0.08) / 0.2);
        if (cheekL < 1) z += (1 - cheekL * cheekL) * 0.06;
        if (cheekR < 1) z += (1 - cheekR * cheekR) * 0.06;

        positions.push(x, y, z);
      }
    }

    const stride = cols + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = r * stride + c;
        const b = a + 1;
        const d = (r + 1) * stride + c;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildHairGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const indices: number[] = [];
    // Left & right side-locks framing Nika's face + subtle front bangs
    const addRibbon = (xCenter: number, xWidth: number, yTop: number, yBot: number, zBase: number) => {
      const baseIdx = positions.length / 3;
      const segs = 7;
      for (let i = 0; i <= segs; i++) {
        const p = i / segs;
        const y = yTop + (yBot - yTop) * p;
        const flare = Math.sin(p * Math.PI) * 0.06;
        positions.push(xCenter - xWidth * 0.5 - flare, y, zBase - p * 0.12);
        positions.push(xCenter + xWidth * 0.5 + flare, y, zBase - p * 0.12 + 0.05);
      }
      for (let i = 0; i < segs; i++) {
        const a = baseIdx + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    };

    addRibbon(-0.92, 0.24, 0.62, -0.95, 0.28);
    addRibbon(0.92, 0.24, 0.62, -0.95, 0.28);
    // Center bangs wisps
    addRibbon(-0.36, 0.22, 0.98, 0.34, 0.68);
    addRibbon(0.0, 0.2, 1.02, 0.3, 0.74);
    addRibbon(0.36, 0.22, 0.98, 0.34, 0.68);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  render(p: WireframeRenderParams): void {
    if (this.disposed) return;

    // Emotion-reactive neon colors
    this.faceWireMat.color.setHSL(((p.hue1 % 360) + 360) % 360 / 360, 0.92, 0.68);
    this.hairWireMat.color.setHSL(((p.hue2 % 360) + 360) % 360 / 360, 0.95, 0.72);
    this.headphoneMat.color.setHSL(((p.hue1 % 360) + 360) % 360 / 360, 0.95, 0.75);
    this.eyeMat.color.setHSL(((p.hue2 % 360) + 360) % 360 / 360, 0.98, 0.72);

    // Smooth 3D head pose
    this.headGroup.rotation.z = -p.headRot * 0.9;
    this.headGroup.rotation.y = Math.sin(p.t * 0.7) * 0.14 + p.eyeLookX * 0.18;
    this.headGroup.rotation.x = Math.sin(p.t * 0.9) * 0.05 - p.eyeLookY * 0.12;
    this.headGroup.position.set(p.headX * 0.002, -p.headY * 0.002 + Math.sin(p.t * 1.6) * 0.02, 0);

    // Blink & gaze
    const eyeScaleY = Math.max(0.08, 1 - p.blink * 0.92);
    this.leftEyeGroup.scale.set(1, eyeScaleY, 1);
    this.rightEyeGroup.scale.set(1, eyeScaleY, 1);
    this.leftPupil.position.x = p.eyeLookX * 0.035;
    this.leftPupil.position.y = -p.eyeLookY * 0.025;
    this.rightPupil.position.x = p.eyeLookX * 0.035;
    this.rightPupil.position.y = -p.eyeLookY * 0.025;

    // Eyebrow emotion tilt
    const browTilt = p.emotion === "angry" ? -0.18 : p.emotion === "sad" ? 0.18 : 0;
    const browLift = p.emotion === "surprised" || p.emotion === "happy" ? 0.04 : 0;
    this.leftBrow.rotation.z = -browTilt;
    this.rightBrow.rotation.z = browTilt;
    this.leftBrow.position.y = browLift;
    this.rightBrow.position.y = browLift;

    // Lip-sync mouth deformation
    const openAmt = Math.min(0.18, p.mouth.volume * 0.24 + p.talkMix * 0.08 + p.mouth.aa * 0.08);
    const widthScale = 1 + (p.mouth.ee + p.mouth.ih) * 0.22 - p.mouth.ou * 0.25 + p.happyMix * 0.15;
    const smileCurve = p.happyMix * 0.05 - (p.emotion === "sad" ? 0.04 : 0);

    const upperAttr = this.upperLip.geometry.getAttribute("position") as THREE.BufferAttribute;
    const lowerAttr = this.lowerLip.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i <= 12; i++) {
      const u = (i / 12) * 2 - 1;
      const arch = 1 - u * u;
      const lx = u * 0.22 * widthScale;
      const cornerLift = u * u * smileCurve;
      upperAttr.setXYZ(i, lx, -0.41 + arch * (0.02 + openAmt * 0.35) + cornerLift, 0.87);
      lowerAttr.setXYZ(i, lx, -0.42 - arch * (0.015 + openAmt * 0.85) + cornerLift, 0.87);
    }
    upperAttr.needsUpdate = true;
    lowerAttr.needsUpdate = true;

    this.innerMouthMesh.visible = openAmt > 0.025;
    this.innerMouthMesh.scale.set(widthScale, Math.max(0.12, openAmt * 4.2), 1);

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.dispose();
  }
}

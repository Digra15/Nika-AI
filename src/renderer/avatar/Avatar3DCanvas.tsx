import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import type { AvatarActivityState, EmotionType, MoodType } from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import type { AvatarGestureType, AvatarTransformType } from "./AvatarController";
import { NikaGiftProps3D, type NikaGiftPropType } from "./NikaGiftProps3D";

export interface Avatar3DCanvasProps {
  avatarBase64: string | null;
  avatarUrl?: string;
  wireframeHolo?: boolean;
  avatarGender?: "female" | "male";
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood?: MoodType;
  gestureSignal?: { type: AvatarGestureType; seq: number } | null;
  transformSignal?: { type: AvatarTransformType; prop?: NikaGiftPropType; seq: number; label?: string } | null;
  activeTool?: string | null;
  cameraActive?: boolean;
  petMode?: boolean;
  audioPipeline: AudioPipeline;
}

function ProceduralAnimeFallback({
  avatarState,
  emotion,
  audioPipeline
}: {
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  audioPipeline: AudioPipeline;
}) {
  const headRef = useRef<THREE.Group>(null);
  const mouthRef = useRef<THREE.Mesh>(null);
  const leftEyeRef = useRef<THREE.Mesh>(null);
  const rightEyeRef = useRef<THREE.Mesh>(null);
  const blinkTimer = useRef(0);

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime;
    const mouth = audioPipeline.getMouthMetrics();

    if (headRef.current) {
      const targetRotY = state.pointer.x * 0.25 + (avatarState === "talking" ? Math.sin(t * 3.5) * 0.05 : 0);
      const targetRotX =
        -state.pointer.y * 0.15 +
        (avatarState === "thinking" ? -0.1 : avatarState === "listening" ? 0.06 : Math.sin(t * 1.4) * 0.03);
      headRef.current.rotation.y = THREE.MathUtils.lerp(headRef.current.rotation.y, targetRotY, delta * 6);
      headRef.current.rotation.x = THREE.MathUtils.lerp(headRef.current.rotation.x, targetRotX, delta * 6);
      headRef.current.position.y = 1.2 + Math.sin(t * 2) * 0.025;
    }

    if (mouthRef.current) {
      const openScale = avatarState === "talking" ? 0.35 + mouth.aa * 2.2 : emotion === "laugh" ? 1.3 : 0.2;
      mouthRef.current.scale.y = THREE.MathUtils.lerp(mouthRef.current.scale.y, openScale, delta * 18);
    }

    blinkTimer.current += delta;
    const isBlinking = blinkTimer.current > 3.6 && blinkTimer.current < 3.76;
    if (blinkTimer.current >= 3.76) blinkTimer.current = 0;
    const eyeScaleY = isBlinking ? 0.08 : emotion === "happy" || emotion === "laugh" ? 0.55 : 1;
    if (leftEyeRef.current && rightEyeRef.current) {
      leftEyeRef.current.scale.y = THREE.MathUtils.lerp(leftEyeRef.current.scale.y, eyeScaleY, delta * 20);
      rightEyeRef.current.scale.y = THREE.MathUtils.lerp(rightEyeRef.current.scale.y, eyeScaleY, delta * 20);
    }
  });

  const auraColor = useMemo(() => {
    switch (emotion) {
      case "happy":
      case "laugh":
        return "#22d3ee";
      case "angry":
        return "#fb7185";
      case "sad":
        return "#60a5fa";
      case "surprised":
        return "#facc15";
      default:
        return "#a855f7";
    }
  }, [emotion]);

  return (
    <group>
      {/* Stylized Anime Holo-Companion Bust */}
      <mesh position={[0, 0.35, 0]}>
        <cylinderGeometry args={[0.26, 0.42, 0.9, 32]} />
        <meshStandardMaterial color="#1f1238" metalness={0.4} roughness={0.35} />
      </mesh>
      <mesh position={[0, 0.35, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.45, 0.015, 16, 48]} />
        <meshBasicMaterial color={auraColor} />
      </mesh>

      <group ref={headRef} position={[0, 1.2, 0]}>
        <mesh>
          <sphereGeometry args={[0.42, 32, 32]} />
          <meshStandardMaterial color="#fce7f3" roughness={0.55} />
        </mesh>
        {/* Hair cap */}
        <mesh position={[0, 0.1, -0.04]}>
          <sphereGeometry args={[0.445, 32, 32, 0, Math.PI * 2, 0, Math.PI * 0.58]} />
          <meshStandardMaterial color="#4c1d95" roughness={0.4} />
        </mesh>
        {/* Cyan cyber headset */}
        <mesh position={[-0.43, 0.04, 0]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.1, 0.1, 0.06, 20]} />
          <meshStandardMaterial color="#22d3ee" emissive="#22d3ee" emissiveIntensity={0.6} />
        </mesh>
        <mesh position={[0.43, 0.04, 0]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.1, 0.1, 0.06, 20]} />
          <meshStandardMaterial color="#22d3ee" emissive="#22d3ee" emissiveIntensity={0.6} />
        </mesh>
        {/* Eyes */}
        <mesh ref={leftEyeRef} position={[-0.14, 0.02, 0.39]}>
          <sphereGeometry args={[0.055, 16, 16]} />
          <meshStandardMaterial color="#22d3ee" emissive="#06b6d4" emissiveIntensity={0.8} />
        </mesh>
        <mesh ref={rightEyeRef} position={[0.14, 0.02, 0.39]}>
          <sphereGeometry args={[0.055, 16, 16]} />
          <meshStandardMaterial color="#22d3ee" emissive="#06b6d4" emissiveIntensity={0.8} />
        </mesh>
        {/* Mouth */}
        <mesh ref={mouthRef} position={[0, -0.15, 0.39]}>
          <boxGeometry args={[0.11, 0.04, 0.03]} />
          <meshStandardMaterial color="#f43f5e" />
        </mesh>
      </group>
    </group>
  );
}

function VRMModel({
  avatarBase64,
  avatarUrl,
  wireframeHolo = false,
  avatarGender = "female",
  avatarState,
  emotion,
  gestureSignal,
  transformSignal,
  audioPipeline
}: Avatar3DCanvasProps) {
  const { scene } = useThree();
  const [vrm, setVrm] = useState<VRM | null>(null);
  const [rawGroup, setRawGroup] = useState<THREE.Object3D | null>(null);
  const blinkRef = useRef({ timer: 0, nextBlink: 3.2, doublePending: false });
  const directMorphMeshesRef = useRef<
    Array<{
      influences: number[];
      aa?: number;
      ih?: number;
      ou?: number;
      ee?: number;
      oh?: number;
      blink?: number;
    }>
  >([]);
  const idlePoseRef = useRef({
    timer: 0,
    nextSwitch: 1.8,
    headY: 0,
    headX: 0,
    headZ: 0,
    spineY: 0,
    spineZ: 0,
    eyeX: 0,
    eyeY: 1.44
  });
  const activeGestureRef = useRef<{
    type: AvatarGestureType;
    startedAt: number;
    durationSec: number;
    seq: number;
  }>({ type: "none", startedAt: 0, durationSec: 0, seq: 0 });
  const activeTransformRef = useRef<{
    type: AvatarTransformType;
    startedAt: number;
    durationSec: number;
    seq: number;
  }>({ type: "none", startedAt: 0, durationSec: 18, seq: 0 });
  const smoothMouth = useRef({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  const smoothEmo = useRef({ happy: 0, sad: 0, angry: 0, surprised: 0, relaxed: 0 });
  const wireMaterialsRef = useRef<THREE.Material[]>([]);
  const wireOverlayMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const hairMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const eyeGlowSpritesRef = useRef<THREE.Sprite[]>([]);
  const kaiReactorRef = useRef<THREE.Mesh | null>(null);
  const kaiVisorRef = useRef<THREE.Mesh | null>(null);
  const lookTargetRef = useRef<THREE.Object3D>(new THREE.Object3D());
  const headBaseYRef = useRef<number>(1.45);

  const [activeProp, setActiveProp] = useState<NikaGiftPropType>("none");

  useEffect(() => {
    if (!transformSignal) {
      setActiveProp("none");
      return;
    }
    if (transformSignal.prop && transformSignal.prop !== "none") {
      setActiveProp(transformSignal.prop);
    } else {
      setActiveProp("none");
    }
    if (transformSignal.type === "none") return;
    if (transformSignal.seq === activeTransformRef.current.seq) return;
    activeTransformRef.current = {
      type: transformSignal.type,
      startedAt: performance.now(),
      durationSec: 18,
      seq: transformSignal.seq
    };
  }, [transformSignal]);

  useEffect(() => {
    if (!gestureSignal || gestureSignal.type === "none") return;
    if (gestureSignal.seq === activeGestureRef.current.seq) return;
    const durationSec =
      gestureSignal.type === "celebrate"
        ? 3.6
        : gestureSignal.type === "dance"
          ? 3.2
          : gestureSignal.type === "heart_pose"
            ? 2.8
            : 2.3;
    activeGestureRef.current = {
      type: gestureSignal.type,
      startedAt: performance.now(),
      durationSec,
      seq: gestureSignal.seq
    };
  }, [gestureSignal]);

  useEffect(() => {
    if (!avatarBase64 && !avatarUrl) {
      setVrm(null);
      setRawGroup(null);
      return;
    }

    let cancelled = false;
    let revokeUrl: string | null = null;
    let url = avatarUrl ?? "";
    if (avatarBase64) {
      const binary = atob(avatarBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: "model/gltf-binary" });
      url = URL.createObjectURL(blob);
      revokeUrl = url;
    }

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    loader.load(
      url,
      (gltf) => {
        if (cancelled) return;
        const loadedVrm = gltf.userData.vrm as VRM | undefined;
        wireMaterialsRef.current = [];

        if (loadedVrm) {
          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.combineSkeletons(gltf.scene);
        }

        if (wireframeHolo) {
          const isBustMesh = (name: string): boolean => {
            if (/bottom|skirt|pant|shoe|sock|leg|arm|hand|sleeve|glove/i.test(name)) {
              return false;
            }
            return true;
          };

          const bustClipPlanes = [
            new THREE.Plane(new THREE.Vector3(0, 1, 0), avatarGender === "male" ? -1.26 : -1.14),
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.18),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.18)
          ];

          const flatSkinMat = new THREE.MeshStandardMaterial({
            color: 0xf7d7c8,
            roughness: 0.8,
            metalness: 0.02,
            clippingPlanes: bustClipPlanes
          });
          const nikaJacketMat = new THREE.MeshStandardMaterial({
            color: 0x1a1528,
            roughness: 0.5,
            metalness: 0.25,
            emissive: 0x2e1065,
            emissiveIntensity: 0.3,
            transparent: true,
            opacity: 0.42,
            clippingPlanes: bustClipPlanes
          });
          const nikaHairMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            roughness: 0.5,
            metalness: 0.12,
            emissive: 0x3b0764,
            emissiveIntensity: 0.22,
            clippingPlanes: bustClipPlanes
          });
          nikaHairMat.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader
              .replace("#include <common>", "#include <common>\nvarying float vHairWorldY;")
              .replace(
                "#include <project_vertex>",
                "#include <project_vertex>\nvHairWorldY = (modelMatrix * vec4(transformed, 1.0)).y;"
              );
            shader.fragmentShader = shader.fragmentShader
              .replace("#include <common>", "#include <common>\nvarying float vHairWorldY;")
              .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
                float hairGrad = clamp((vHairWorldY - 1.24) / 0.34, 0.0, 1.0);
                vec3 bottomPurple = vec3(0.45, 0.16, 0.76);
                vec3 topLavender = vec3(0.75, 0.64, 0.96);
                diffuseColor.rgb *= mix(bottomPurple, topLavender, hairGrad);`
              );
          };
          nikaHairMat.customProgramCacheKey = () => "nika-hair-lavender-purple-grad";
          hairMatRef.current = nikaHairMat;
          const hiddenSubMat = new THREE.MeshBasicMaterial({ visible: false });
          wireMaterialsRef.current.push(flatSkinMat, nikaJacketMat, nikaHairMat, hiddenSubMat);

          const wireOverlayMat = new THREE.MeshBasicMaterial({
            color: avatarGender === "male" ? 0x38bdf8 : 0xf472b6,
            wireframe: true,
            transparent: true,
            opacity: 0.36,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
            toneMapped: false,
            clippingPlanes: bustClipPlanes
          });
          wireOverlayMatRef.current = wireOverlayMat;
          wireMaterialsRef.current.push(wireOverlayMat);

          const bustMeshes: THREE.Mesh[] = [];
          directMorphMeshesRef.current = [];
          gltf.scene.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const mesh = obj as THREE.Mesh;
              if (!isBustMesh(mesh.name)) {
                mesh.visible = false;
                return;
              }
              if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) {
                const dict = mesh.morphTargetDictionary ?? {};
                const findIdx = (needle: string) => {
                  const key = Object.keys(dict).find((k) => k.toLowerCase().includes(needle));
                  return key !== undefined ? dict[key] : undefined;
                };
                let aa = findIdx("vrc_v_aa");
                let ih = findIdx("vrc_v_ih");
                let ou = findIdx("vrc_v_ou");
                let ee = findIdx("vrc_v_ee");
                let oh = findIdx("vrc_v_oh");
                let blink = findIdx("vrc_blink");
                // Avatar_Orion.vrm stores targetNames in non-standard extras so GLTFLoader leaves numeric keys
                if (aa === undefined && mesh.morphTargetInfluences.length === 16) {
                  aa = 14;
                  ih = 8;
                  ou = 4;
                  ee = 10;
                  oh = 5;
                  blink = 13;
                }
                if (aa !== undefined || ih !== undefined || ou !== undefined || ee !== undefined || oh !== undefined || blink !== undefined) {
                  directMorphMeshesRef.current.push({
                    influences: mesh.morphTargetInfluences,
                    aa,
                    ih,
                    ou,
                    ee,
                    oh,
                    blink
                  });
                }
              }
              const isArr = Array.isArray(mesh.material);
              const mats: THREE.Material[] = isArr ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
              const mapped = mats.map((m) => {
                if (!m) return m;
                if (/bottom|skirt|pant|shoe|sock/i.test(m.name)) {
                  return hiddenSubMat;
                }
                if (/_CLOTH|cloth|top|dress|shirt|jacket|hoodie|ribbon|tie/i.test(m.name)) {
                  return nikaJacketMat;
                }
                if (/_SKIN|skin/i.test(m.name)) {
                  return flatSkinMat;
                }
                if (/_HAIR|hair/i.test(m.name)) {
                  return nikaHairMat;
                }
                if (/eyeiris|iris/i.test(m.name)) {
                  const eyeMat = m as THREE.MeshStandardMaterial & { shadeColorFactor?: THREE.Color };
                  if (eyeMat.color instanceof THREE.Color) {
                    eyeMat.color.set(avatarGender === "male" ? 0x38bdf8 : 0xc084fc);
                  }
                  if (eyeMat.shadeColorFactor instanceof THREE.Color) {
                    eyeMat.shadeColorFactor.set(0x6b21a8);
                  }
                  if (eyeMat.emissive instanceof THREE.Color) {
                    eyeMat.emissive.set(0x4c1d95);
                  }
                }
                m.clippingPlanes = bustClipPlanes;
                if ("clipping" in m) {
                  (m as THREE.ShaderMaterial).clipping = true;
                }
                m.needsUpdate = true;
                return m;
              });
              mesh.material = isArr ? mapped : mapped[0];
              bustMeshes.push(mesh);
            }
          });

          // Overlay synced neon wireframe only on visible non-cloth sub-materials
          for (const mesh of bustMeshes) {
            const isArr = Array.isArray(mesh.material);
            const mats: THREE.Material[] = isArr ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
            const wireMat: THREE.Material | THREE.Material[] = isArr
              ? mats.map((m) => (m === hiddenSubMat ? hiddenSubMat : wireOverlayMat))
              : mats[0] === hiddenSubMat
                ? hiddenSubMat
                : wireOverlayMat;

            if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
              const sm = mesh as THREE.SkinnedMesh;
              const wireClone = new THREE.SkinnedMesh(sm.geometry, wireMat);
              wireClone.skeleton = sm.skeleton;
              wireClone.bindMatrix.copy(sm.bindMatrix);
              wireClone.bindMatrixInverse.copy(sm.bindMatrixInverse);
              wireClone.morphTargetDictionary = sm.morphTargetDictionary;
              wireClone.morphTargetInfluences = sm.morphTargetInfluences;
              wireClone.position.copy(sm.position);
              wireClone.rotation.copy(sm.rotation);
              wireClone.scale.copy(sm.scale);
              wireClone.frustumCulled = false;
              sm.parent?.add(wireClone);
            } else {
              const wireClone = new THREE.Mesh(mesh.geometry, wireMat);
              if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
                wireClone.morphTargetDictionary = mesh.morphTargetDictionary;
                wireClone.morphTargetInfluences = mesh.morphTargetInfluences;
              }
              wireClone.position.copy(mesh.position);
              wireClone.rotation.copy(mesh.rotation);
              wireClone.scale.copy(mesh.scale);
              mesh.parent?.add(wireClone);
            }
          }
        }

        if (loadedVrm) {
          loadedVrm.scene.rotation.y = Math.PI;
          loadedVrm.scene.updateMatrixWorld(true);
          const headBone = loadedVrm.humanoid?.getNormalizedBoneNode("head");
          if (headBone) {
            const wp = new THREE.Vector3();
            headBone.getWorldPosition(wp);
            headBaseYRef.current = wp.y;

            if (wireframeHolo && avatarGender !== "male") {
              const headsetGroup = new THREE.Group();
              const hsDarkMat = new THREE.MeshStandardMaterial({
                color: 0x141022,
                roughness: 0.4,
                metalness: 0.5,
                emissive: 0x2e1065,
                emissiveIntensity: 0.25,
                transparent: true,
                opacity: 0.42
              });
              const hsCushionMat = new THREE.MeshStandardMaterial({
                color: 0x1e1930,
                roughness: 0.75,
                metalness: 0.1,
                transparent: true,
                opacity: 0.42
              });
              const hsWireMat = new THREE.MeshBasicMaterial({
                color: 0xf472b6,
                wireframe: true,
                transparent: true,
                opacity: 0.46,
                toneMapped: false
              });
              const hsNeonMat = new THREE.MeshBasicMaterial({
                color: 0xd946ef,
                toneMapped: false
              });
              const hsCoreMat = new THREE.MeshBasicMaterial({
                color: 0xa855f7,
                toneMapped: false
              });
              const nClipMat = new THREE.MeshStandardMaterial({
                color: 0x9333ea,
                emissive: 0x7e22ce,
                emissiveIntensity: 0.65,
                roughness: 0.25,
                metalness: 0.5
              });
              wireMaterialsRef.current.push(hsDarkMat, hsCushionMat, hsWireMat, hsNeonMat, hsCoreMat, nClipMat);

              const addWithWire = (geom: THREE.BufferGeometry, mat: THREE.Material, pos: [number, number, number], rot?: [number, number, number]) => {
                const m = new THREE.Mesh(geom, mat);
                m.position.set(...pos);
                if (rot) m.rotation.set(...rot);
                headsetGroup.add(m);

                const w = new THREE.Mesh(geom, hsWireMat);
                w.position.set(...pos);
                if (rot) w.rotation.set(...rot);
                headsetGroup.add(w);
              };

              // Curved headband over the head
              addWithWire(new THREE.TorusGeometry(0.114, 0.011, 12, 36, Math.PI), hsDarkMat, [0, 0.072, 0]);

              // Left & right earcups with glowing neon rings & wireframe
              for (const side of [-1, 1]) {
                addWithWire(
                  new THREE.CylinderGeometry(0.036, 0.034, 0.022, 24),
                  hsDarkMat,
                  [side * 0.114, 0.066, 0],
                  [0, 0, Math.PI / 2]
                );
                addWithWire(
                  new THREE.TorusGeometry(0.03, 0.01, 12, 24),
                  hsCushionMat,
                  [side * 0.102, 0.066, 0],
                  [0, Math.PI / 2, 0]
                );

                const neonRing = new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.0032, 10, 28), hsNeonMat);
                neonRing.rotation.y = Math.PI / 2;
                neonRing.position.set(side * 0.126, 0.066, 0);
                headsetGroup.add(neonRing);

                const coreCap = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.003, 20), hsCoreMat);
                coreCap.rotation.z = Math.PI / 2;
                coreCap.position.set(side * 0.126, 0.066, 0);
                headsetGroup.add(coreCap);
              }

              // Gaming mic boom on left earcup pointing toward mouth
              const forwardSign = loadedVrm.meta?.metaVersion === "1" ? 1 : -1;
              addWithWire(
                new THREE.CylinderGeometry(0.0025, 0.002, 0.075, 10),
                hsDarkMat,
                [-0.108, 0.046, 0.034 * forwardSign],
                [1.15 * forwardSign, 0, -0.35]
              );

              const micTip = new THREE.Mesh(new THREE.SphereGeometry(0.005, 10, 10), hsNeonMat);
              micTip.position.set(-0.092, 0.028, 0.068 * forwardSign);
              headsetGroup.add(micTip);

              // Signature purple "N" hair clip on female Nika avatar
              const nClipGroup = new THREE.Group();
              const barL = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.025, 0.005), nClipMat);
              barL.position.set(-0.008, 0, 0);
              const barR = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.025, 0.005), nClipMat);
              barR.position.set(0.008, 0, 0);
              const barDiag = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.028, 0.005), nClipMat);
              barDiag.rotation.z = 0.59 * forwardSign;
              nClipGroup.add(barL, barR, barDiag);
              nClipGroup.scale.setScalar(1.15);
              nClipGroup.position.set(-0.052, 0.135, 0.102 * forwardSign);
              nClipGroup.rotation.set(-0.24 * forwardSign, -0.35 * forwardSign, -0.18);
              headsetGroup.add(nClipGroup);

              headBone.add(headsetGroup);
              eyeGlowSpritesRef.current = [];
            } else if (wireframeHolo && avatarGender === "male") {
              // Futuristic glowing cyan dot inside each eye socket of the K.A.I robot bust
              const forwardSign = loadedVrm.meta?.metaVersion === "1" ? 1 : -1;
              const glowCanvas = document.createElement("canvas");
              glowCanvas.width = 128;
              glowCanvas.height = 128;
              const gctx = glowCanvas.getContext("2d");
              if (gctx) {
                const grad = gctx.createRadialGradient(64, 64, 2, 64, 64, 60);
                grad.addColorStop(0, "rgba(255, 255, 255, 1)");
                grad.addColorStop(0.16, "rgba(186, 230, 253, 0.98)");
                grad.addColorStop(0.35, "rgba(56, 189, 248, 0.72)");
                grad.addColorStop(0.7, "rgba(14, 165, 233, 0.16)");
                grad.addColorStop(1, "rgba(14, 165, 233, 0)");
                gctx.fillStyle = grad;
                gctx.fillRect(0, 0, 128, 128);
              }
              const glowTex = new THREE.CanvasTexture(glowCanvas);
              const eyeGroup = new THREE.Group();
              const sprites: THREE.Sprite[] = [];
              for (const side of [-1, 1]) {
                const spMat = new THREE.SpriteMaterial({
                  map: glowTex,
                  color: 0xffffff,
                  transparent: true,
                  blending: THREE.AdditiveBlending,
                  depthTest: false,
                  toneMapped: false
                });
                const sp = new THREE.Sprite(spMat);
                sp.position.set(side * 0.032, 0.088, 0.095 * forwardSign);
                sp.scale.set(0.048, 0.048, 1);
                sp.renderOrder = 10;
                eyeGroup.add(sp);
                sprites.push(sp);
              }
              headBone.add(eyeGroup);
              eyeGlowSpritesRef.current = sprites;

              // Subtle horizontal cyan visor scanline across eyes
              const visorMat = new THREE.MeshBasicMaterial({
                color: 0x38bdf8,
                transparent: true,
                opacity: 0.22,
                blending: THREE.AdditiveBlending,
                depthTest: false,
                toneMapped: false
              });
              const visorMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.115, 0.0055), visorMat);
              visorMesh.position.set(0, 0.088, 0.101 * forwardSign);
              visorMesh.renderOrder = 9;
              headBone.add(visorMesh);
              kaiVisorRef.current = visorMesh;
              wireMaterialsRef.current.push(visorMat);

              // Chest Arc Reactor mini ring on upper torso
              const chestBone = loadedVrm.humanoid?.getNormalizedBoneNode("chest") ?? loadedVrm.humanoid?.getNormalizedBoneNode("upperChest") ?? loadedVrm.humanoid?.getNormalizedBoneNode("spine");
              if (chestBone) {
                const reactorMat = new THREE.MeshBasicMaterial({
                  color: 0x38bdf8,
                  transparent: true,
                  opacity: 0.85,
                  blending: THREE.AdditiveBlending,
                  toneMapped: false
                });
                const reactorMesh = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.0038, 12, 32), reactorMat);
                reactorMesh.position.set(0, 0.05, 0.115 * forwardSign);
                chestBone.add(reactorMesh);
                kaiReactorRef.current = reactorMesh;
                wireMaterialsRef.current.push(reactorMat);
              }
            } else {
              eyeGlowSpritesRef.current = [];
              kaiReactorRef.current = null;
              kaiVisorRef.current = null;
            }
          }

          setVrm(loadedVrm);
          setRawGroup(null);
        } else {
          setVrm(null);
          setRawGroup(gltf.scene);
        }
        if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      },
      undefined,
      (err) => {
        console.error("Failed to load VRM/GLB:", err);
        if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      }
    );

    return () => {
      cancelled = true;
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    };
  }, [avatarBase64, avatarUrl, wireframeHolo, avatarGender, scene]);

  useFrame((state, delta) => {
    if (!vrm) return;
    const t = state.clock.elapsedTime;
    const exp = vrm.expressionManager;

    // 1. Lip-sync (strong dominant-vowel shaping + crisp syllabic pulse so talking is unmistakably clear)
    const mouth = audioPipeline.getMouthMetrics();
    const vol = avatarState === "talking" ? Math.min(1, Math.max(mouth.volume, mouth.aa * 0.9, mouth.oh * 0.7)) : 0;
    const isAudible = vol > 0.025;
    const syllable = isAudible
      ? 0.08 + 0.92 * Math.max(0, Math.sin(t * 17.5) * 0.65 + Math.cos(t * 24.5) * 0.35 + 0.22)
      : 0;
    const maxV = Math.max(0.04, mouth.aa, mouth.ih, mouth.ou, mouth.ee, mouth.oh);
    const wAa = Math.pow(mouth.aa / maxV, 3);
    const wIh = Math.pow(mouth.ih / maxV, 3) * (0.45 + 0.55 * Math.max(0, Math.sin(t * 11.8)));
    const wOu = Math.pow(mouth.ou / maxV, 3) * (0.45 + 0.55 * Math.max(0, Math.cos(t * 10.1)));
    const wEe = Math.pow(mouth.ee / maxV, 3) * (0.45 + 0.55 * Math.max(0, Math.sin(t * 13.7 + 1.2)));
    const wOh = Math.pow(mouth.oh / maxV, 3) * (0.45 + 0.55 * Math.max(0, Math.cos(t * 12.5 + 0.7)));
    const wSum = Math.max(0.001, wAa + wIh + wOu + wEe + wOh);
    const drive = 0.92 * Math.min(1, Math.pow(vol, 0.68) * 1.35) * Math.min(1, syllable);

    const targetAa = isAudible ? (wAa / wSum) * drive : 0;
    const targetIh = isAudible ? (wIh / wSum) * drive : 0;
    const targetOu = isAudible ? (wOu / wSum) * drive : 0;
    const targetEe = isAudible ? (wEe / wSum) * drive : 0;
    const targetOh = isAudible ? (wOh / wSum) * drive : 0;

    const lerpRate = Math.min(1, delta * 28);
    smoothMouth.current.aa = THREE.MathUtils.lerp(smoothMouth.current.aa, targetAa, lerpRate);
    smoothMouth.current.ih = THREE.MathUtils.lerp(smoothMouth.current.ih, targetIh, lerpRate);
    smoothMouth.current.ou = THREE.MathUtils.lerp(smoothMouth.current.ou, targetOu, lerpRate);
    smoothMouth.current.ee = THREE.MathUtils.lerp(smoothMouth.current.ee, targetEe, lerpRate);
    smoothMouth.current.oh = THREE.MathUtils.lerp(smoothMouth.current.oh, targetOh, lerpRate);

    if (exp) {
      exp.setValue("aa", smoothMouth.current.aa);
      exp.setValue("ih", smoothMouth.current.ih);
      exp.setValue("ou", smoothMouth.current.ou);
      exp.setValue("ee", smoothMouth.current.ee);
      exp.setValue("oh", smoothMouth.current.oh);

      // 2. Blinking (with occasional natural double-blink)
      blinkRef.current.timer += delta;
      let blinkVal = 0;
      if (blinkRef.current.timer > blinkRef.current.nextBlink) {
        const elapsed = blinkRef.current.timer - blinkRef.current.nextBlink;
        if (elapsed < 0.14) {
          blinkVal = Math.sin((elapsed / 0.14) * Math.PI);
        } else {
          blinkRef.current.timer = 0;
          if (!blinkRef.current.doublePending && Math.random() < 0.22) {
            blinkRef.current.doublePending = true;
            blinkRef.current.nextBlink = 0.18;
          } else {
            blinkRef.current.doublePending = false;
            blinkRef.current.nextBlink = 2.0 + Math.random() * 3.4;
          }
        }
      }
      exp.setValue("blink", blinkVal);
      for (const m of directMorphMeshesRef.current) {
        if (m.aa !== undefined) m.influences[m.aa] = smoothMouth.current.aa;
        if (m.ih !== undefined) m.influences[m.ih] = smoothMouth.current.ih;
        if (m.ou !== undefined) m.influences[m.ou] = smoothMouth.current.ou;
        if (m.ee !== undefined) m.influences[m.ee] = smoothMouth.current.ee;
        if (m.oh !== undefined) m.influences[m.oh] = smoothMouth.current.oh;
        if (m.blink !== undefined) m.influences[m.blink] = blinkVal;
      }
      // Dynamic K.A.I eye glow color (cyan idle, violet thinking, red angry/error, gold excited) + voice pulse
      const isErrorState = emotion === "angry" || activeTransformRef.current.type === "devil_rage" || activeGestureRef.current.type === "bonk_hit";
      const isGoldState = emotion === "excited" || activeTransformRef.current.type === "cyber_gold" || activeGestureRef.current.type === "celebrate";
      const isThinkState = avatarState === "thinking" || emotion === "thinking";
      const targetEyeColor = isErrorState
        ? Math.sin(t * 36) > 0
          ? 0xff2e4c
          : 0x991b1b
        : isGoldState
          ? 0xfacc15
          : isThinkState
            ? 0xa855f7
            : emotion === "happy" || emotion === "laugh"
              ? 0x22d3ee
              : 0x38bdf8;
      const eyePulse = 1 + Math.min(0.45, vol * 1.4) + (isThinkState ? Math.sin(t * 6) * 0.12 : 0);
      const eyeSize = 0.048 * eyePulse;
      for (const sp of eyeGlowSpritesRef.current) {
        const sy = Math.max(0.005, eyeSize * (1 - blinkVal * 0.92));
        sp.scale.set(eyeSize, sy, 1);
        (sp.material as THREE.SpriteMaterial).color.setHex(targetEyeColor);
      }
      if (kaiVisorRef.current) {
        kaiVisorRef.current.position.y = 0.088 + Math.sin(t * (isErrorState ? 14 : 2.8)) * 0.014;
        const vMat = kaiVisorRef.current.material as THREE.MeshBasicMaterial;
        vMat.color.setHex(targetEyeColor);
        vMat.opacity = isErrorState ? 0.55 : isAudible ? 0.36 : 0.16;
      }
      if (kaiReactorRef.current) {
        const rScale = 1 + Math.min(0.28, vol * 0.9) + Math.sin(t * 3.2) * 0.04;
        kaiReactorRef.current.scale.setScalar(rScale);
        kaiReactorRef.current.rotation.z += delta * (isErrorState ? 4.5 : 0.9);
        const rMat = kaiReactorRef.current.material as THREE.MeshBasicMaterial;
        rMat.color.setHex(targetEyeColor);
        rMat.opacity = isErrorState ? 0.95 : 0.65 + Math.min(0.35, vol * 1.2);
      }

      // 3. Smooth human-like facial emotion blending (uses real VRM0 facial blendshapes including custom "Surprised")
      const emoLerp = Math.min(1, delta * 7.5);
      const tHappy =
        emotion === "happy" || emotion === "laugh" || emotion === "love" || emotion === "excited"
          ? avatarState === "talking"
            ? 0.34
            : 0.92
          : 0;
      const tSad = emotion === "sad" ? 1.0 : emotion === "shy" ? 0.38 : 0;
      const tAngry = emotion === "angry" ? 1.0 : 0;
      const tSurprised = emotion === "surprised" ? 1.0 : 0;
      const tRelaxed = emotion === "neutral" ? 0.28 : emotion === "shy" ? 0.22 : 0;

      smoothEmo.current.happy = THREE.MathUtils.lerp(smoothEmo.current.happy, tHappy, emoLerp);
      smoothEmo.current.sad = THREE.MathUtils.lerp(smoothEmo.current.sad, tSad, emoLerp);
      smoothEmo.current.angry = THREE.MathUtils.lerp(smoothEmo.current.angry, tAngry, emoLerp);
      smoothEmo.current.surprised = THREE.MathUtils.lerp(smoothEmo.current.surprised, tSurprised, emoLerp);
      smoothEmo.current.relaxed = THREE.MathUtils.lerp(smoothEmo.current.relaxed, tRelaxed, emoLerp);

      exp.setValue("happy", smoothEmo.current.happy);
      exp.setValue("sad", smoothEmo.current.sad);
      exp.setValue("angry", smoothEmo.current.angry);
      exp.setValue("relaxed", smoothEmo.current.relaxed);
      exp.setValue("surprised", smoothEmo.current.surprised);
      // nika_3d.vrm stores Surprised as an unmapped custom preset named "Surprised"
      exp.setValue("Surprised", smoothEmo.current.surprised);
    }

    // Active gift / reaction gesture calculation
    const ag = activeGestureRef.current;
    const gElapsed = ag.type !== "none" ? (performance.now() - ag.startedAt) / 1000 : 0;
    const gActive = ag.type !== "none" && gElapsed < ag.durationSec;
    if (!gActive && ag.type !== "none") {
      ag.type = "none";
    }
    const gEnv = gActive ? Math.sin(Math.min(1, gElapsed / ag.durationSec) * Math.PI) : 0;
    const gDecay = gActive ? Math.exp(-gElapsed * 3.8) : 0;

    let gestHeadX = 0;
    let gestHeadY = 0;
    let gestHeadZ = 0;
    let gestSpineX = 0;
    let gestSpineZ = 0;
    let gestBounceY = 0;
    let wireColorHex = avatarGender === "male" ? 0x38bdf8 : 0xf472b6;
    let wireOpacity = 0.36;

    if (gActive) {
      if (ag.type === "bonk_hit") {
        gestHeadX = -0.36 * gDecay + Math.sin(gElapsed * 44) * 0.14 * gDecay;
        gestHeadZ = 0.32 * gDecay;
        gestHeadY = Math.sin(gElapsed * 34) * 0.18 * gDecay;
        gestSpineX = -0.14 * gDecay;
        gestBounceY = -0.032 * gDecay;
        wireColorHex = 0xf43f5e;
        wireOpacity = 0.36 + 0.52 * gDecay;
        if (exp) {
          exp.setValue("blink", Math.max(0.92 * gDecay, exp.getValue("blink") ?? 0));
        }
      } else if (ag.type === "shock_jump" || ag.type === "dramatic_gasp") {
        gestBounceY = Math.sin(Math.min(1, gElapsed * 3.5) * Math.PI) * 0.055 * gDecay;
        gestHeadX = -0.2 * gDecay;
        wireColorHex = 0x22d3ee;
        wireOpacity = 0.36 + 0.4 * gDecay;
        if (exp) exp.setValue("surprised", Math.max(0.95 * gEnv, exp.getValue("surprised") ?? 0));
      } else if (ag.type === "dance") {
        gestHeadZ = Math.sin(gElapsed * 7.5) * 0.16 * gEnv;
        gestHeadY = Math.sin(gElapsed * 3.75) * 0.18 * gEnv;
        gestSpineZ = Math.sin(gElapsed * 7.5) * 0.07 * gEnv;
        gestBounceY = Math.abs(Math.sin(gElapsed * 7.5)) * 0.024 * gEnv;
        wireColorHex = Math.sin(gElapsed * 7.5) > 0 ? 0x22d3ee : 0xd946ef;
        wireOpacity = 0.55;
      } else if (ag.type === "celebrate" || ag.type === "cheer" || ag.type === "clap") {
        gestBounceY = Math.abs(Math.sin(gElapsed * 6.5)) * 0.03 * gEnv;
        gestHeadX = -0.08 * gEnv + Math.sin(gElapsed * 6.5) * 0.06 * gEnv;
        gestHeadZ = Math.sin(gElapsed * 3.2) * 0.09 * gEnv;
        wireColorHex = 0xfde047;
        wireOpacity = 0.36 + 0.38 * gEnv;
      } else if (ag.type === "heart_pose" || ag.type === "shy_fidget") {
        gestHeadZ = 0.18 * gEnv;
        gestHeadY = -0.14 * gEnv;
        gestHeadX = 0.08 * gEnv;
        wireColorHex = 0xfb7185;
        wireOpacity = 0.36 + 0.32 * gEnv;
      } else if (ag.type === "bow") {
        gestSpineX = 0.22 * gEnv;
        gestHeadX = 0.28 * gEnv;
      } else if (ag.type === "spin_dizzy") {
        gestHeadY = Math.sin(gElapsed * 9) * 0.28 * gDecay;
        gestHeadZ = Math.cos(gElapsed * 9) * 0.18 * gDecay;
        wireColorHex = 0xa855f7;
      }
    }

    // Active transformation mode (Cyber Gold, Devil Rage, Ice Queen, Galaxy Cosmic, Rainbow Party)
    const tr = activeTransformRef.current;
    const trElapsed = tr.type !== "none" ? (performance.now() - tr.startedAt) / 1000 : 0;
    const trActive = tr.type !== "none" && trElapsed < tr.durationSec;
    if (!trActive && tr.type !== "none") {
      tr.type = "none";
    }

    let trHairColor = 0xffffff;
    let trHairEmissive = 0x3b0764;
    let trHairEmissiveIntensity = 0.22;
    let trWireColor: number | null = null;
    let trFloatY = 0;

    if (trActive) {
      if (tr.type === "cyber_gold") {
        trHairColor = 0xfef08a;
        trHairEmissive = 0xd97706;
        trHairEmissiveIntensity = 0.45 + Math.sin(t * 6) * 0.12;
        trWireColor = 0xfde047;
        trFloatY = Math.sin(t * 3.2) * 0.012;
      } else if (tr.type === "devil_rage") {
        trHairColor = 0xfca5a5;
        trHairEmissive = 0xdc2626;
        trHairEmissiveIntensity = 0.55 + Math.sin(t * 8) * 0.15;
        trWireColor = 0xf43f5e;
      } else if (tr.type === "ice_queen") {
        trHairColor = 0xbae6fd;
        trHairEmissive = 0x0284c7;
        trHairEmissiveIntensity = 0.45;
        trWireColor = 0x22d3ee;
        trFloatY = Math.sin(t * 2.0) * 0.01;
      } else if (tr.type === "galaxy_cosmic") {
        const c = new THREE.Color().setHSL((t * 0.18) % 1, 0.85, 0.72);
        trHairColor = c.getHex();
        trHairEmissive = 0x6d28d9;
        trHairEmissiveIntensity = 0.55;
        trWireColor = new THREE.Color().setHSL(((t * 0.25) + 0.5) % 1, 0.95, 0.65).getHex();
        trFloatY = Math.sin(t * 2.4) * 0.018;
      } else if (tr.type === "rainbow_party") {
        const c = new THREE.Color().setHSL((t * 0.65) % 1, 0.9, 0.7);
        trHairColor = c.getHex();
        trHairEmissive = 0xa21caf;
        trHairEmissiveIntensity = 0.45;
        trWireColor = c.getHex();
      }
    }

    if (hairMatRef.current) {
      hairMatRef.current.color.setHex(trHairColor);
      hairMatRef.current.emissive.setHex(trHairEmissive);
      hairMatRef.current.emissiveIntensity = trHairEmissiveIntensity;
    }

    if (wireOverlayMatRef.current) {
      wireOverlayMatRef.current.color.setHex(gActive ? wireColorHex : trWireColor ?? wireColorHex);
      wireOverlayMatRef.current.opacity = trActive && !gActive ? 0.48 : wireOpacity;
    }

    // 4. Non-looping organic head, shoulder/spine & human emotion body-language
    idlePoseRef.current.timer += delta;
    if (idlePoseRef.current.timer >= idlePoseRef.current.nextSwitch) {
      idlePoseRef.current.timer = 0;
      idlePoseRef.current.nextSwitch =
        avatarState === "talking" ? 0.9 + Math.random() * 1.4 : 1.3 + Math.random() * 2.2;

      const roll = Math.random();
      if (roll < 0.45) {
        // Natural left/right glance keeping gaze level with the viewer
        const dir = Math.random() > 0.5 ? 1 : -1;
        const mag = 0.14 + Math.random() * 0.18;
        idlePoseRef.current.headY = dir * mag;
        idlePoseRef.current.headX = (Math.random() - 0.5) * 0.04;
        idlePoseRef.current.headZ = -dir * (0.04 + Math.random() * 0.06);
        idlePoseRef.current.spineY = dir * (0.04 + Math.random() * 0.05);
        idlePoseRef.current.spineZ = dir * 0.025;
        idlePoseRef.current.eyeX = -dir * (0.18 + Math.random() * 0.14);
        idlePoseRef.current.eyeY = 1.38 + (Math.random() - 0.5) * 0.03;
      } else if (roll < 0.72) {
        // Expressive curious head tilt (level gaze, no ceiling staring)
        const tiltDir = Math.random() > 0.5 ? 1 : -1;
        idlePoseRef.current.headY = (Math.random() - 0.5) * 0.12;
        idlePoseRef.current.headX = (Math.random() - 0.5) * 0.035;
        idlePoseRef.current.headZ = tiltDir * (0.07 + Math.random() * 0.06);
        idlePoseRef.current.spineY = (Math.random() - 0.5) * 0.04;
        idlePoseRef.current.spineZ = tiltDir * 0.03;
        idlePoseRef.current.eyeX = (Math.random() - 0.5) * 0.12;
        idlePoseRef.current.eyeY = 1.38 + (Math.random() - 0.5) * 0.025;
      } else {
        // Return gaze straight at viewer
        idlePoseRef.current.headY = (Math.random() - 0.5) * 0.06;
        idlePoseRef.current.headX = (Math.random() - 0.5) * 0.025;
        idlePoseRef.current.headZ = (Math.random() - 0.5) * 0.04;
        idlePoseRef.current.spineY = (Math.random() - 0.5) * 0.02;
        idlePoseRef.current.spineZ = 0;
        idlePoseRef.current.eyeX = (Math.random() - 0.5) * 0.05;
        idlePoseRef.current.eyeY = 1.38 + (Math.random() - 0.5) * 0.02;
      }
    }

    let emoHeadX = 0;
    let emoHeadY = 0;
    let emoHeadZ = 0;
    let emoSpineX = 0;
    let emoBounceY = 0;
    if (emotion === "angry") {
      emoHeadX = -0.04;
      emoHeadY = avatarState === "talking" ? Math.sin(t * 7.2) * 0.05 : 0;
      emoSpineX = 0.04;
    } else if (emotion === "sad") {
      emoHeadX = -0.09;
      emoHeadZ = 0.09;
      emoSpineX = 0.06;
    } else if (emotion === "shy") {
      emoHeadY = -0.14;
      emoHeadZ = 0.11;
      emoHeadX = -0.04;
    } else if (emotion === "surprised") {
      emoHeadX = 0.04;
      emoBounceY = 0.012;
    } else if (emotion === "happy" || emotion === "laugh" || emotion === "excited" || emotion === "love") {
      emoBounceY = Math.abs(Math.sin(t * 3.8)) * (emotion === "excited" ? 0.016 : 0.008);
      emoHeadZ = Math.sin(t * 2.2) * 0.04;
    }

    const head = vrm.humanoid?.getNormalizedBoneNode("head");
    const spine = vrm.humanoid?.getNormalizedBoneNode("spine");
    const leftUpperArm = vrm.humanoid?.getNormalizedBoneNode("leftUpperArm");
    const rightUpperArm = vrm.humanoid?.getNormalizedBoneNode("rightUpperArm");
    const poseLerp = Math.min(1, delta * (gActive ? 14 : avatarState === "talking" ? 4.8 : 2.8));

    if (head) {
      const talkNod = avatarState === "talking" ? Math.sin(t * 4.4) * 0.032 + Math.cos(t * 2.3) * 0.018 : 0;
      const talkSway = avatarState === "talking" ? Math.sin(t * 2.8) * 0.06 : 0;
      const breathHead = Math.sin(t * 1.25) * 0.01;
      const targetY = state.pointer.x * 0.18 + idlePoseRef.current.headY + talkSway + gestHeadY + emoHeadY;
      const rawTargetX =
        -state.pointer.y * 0.04 +
        (avatarState === "thinking"
          ? -0.03
          : avatarState === "listening"
            ? 0.02
            : idlePoseRef.current.headX + breathHead + talkNod) +
        gestHeadX +
        emoHeadX;
      // Clamp pitch so Nika never stares upward at the ceiling
      const targetX = THREE.MathUtils.clamp(rawTargetX, -0.14, 0.08);
      const targetZ = idlePoseRef.current.headZ + Math.sin(t * 0.95) * 0.02 + gestHeadZ + emoHeadZ;

      head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, targetY, poseLerp);
      head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, targetX, poseLerp);
      head.rotation.z = THREE.MathUtils.lerp(head.rotation.z, targetZ, poseLerp);
    }
    if (spine) {
      const breathSpine = Math.sin(t * 1.4) * 0.012;
      spine.rotation.x = THREE.MathUtils.lerp(spine.rotation.x, breathSpine + gestSpineX + emoSpineX, poseLerp);
      spine.rotation.y = THREE.MathUtils.lerp(spine.rotation.y, idlePoseRef.current.spineY, poseLerp);
      spine.rotation.z = THREE.MathUtils.lerp(spine.rotation.z, idlePoseRef.current.spineZ + gestSpineZ, poseLerp);
    }
    if (wireframeHolo) {
      vrm.scene.position.y = 1.42 - headBaseYRef.current + gestBounceY + trFloatY + emoBounceY;
      // Subtle whisper lean-in without overriding OrbitControls camera zoom
      const targetZOffset = emotion === "shy" ? 0.09 : 0;
      vrm.scene.position.z = THREE.MathUtils.lerp(vrm.scene.position.z, targetZOffset, Math.min(1, delta * 3.5));
    }
    if (leftUpperArm) {
      leftUpperArm.rotation.z = 1.32;
    }
    if (rightUpperArm) {
      rightUpperArm.rotation.z = -1.32;
    }

    if (vrm.lookAt) {
      // Lock eye gaze onto the camera even while the head turns left/right/tilts
      const camPos = state.camera.position;
      const microX = Math.sin(t * 2.1) * 0.012;
      const microY = Math.cos(t * 1.6) * 0.008;
      lookTargetRef.current.position.x = THREE.MathUtils.lerp(
        lookTargetRef.current.position.x,
        camPos.x + microX,
        Math.min(1, delta * 12)
      );
      lookTargetRef.current.position.y = THREE.MathUtils.lerp(
        lookTargetRef.current.position.y,
        THREE.MathUtils.clamp(camPos.y + microY, 1.32, 1.44),
        Math.min(1, delta * 12)
      );
      lookTargetRef.current.position.z = camPos.z;
      vrm.lookAt.target = lookTargetRef.current;
    }

    vrm.update(delta);
  });

  if (vrm) {
    const yOffset = wireframeHolo ? 1.42 - headBaseYRef.current : -0.1;
    const headBone = vrm.humanoid?.getNormalizedBoneNode("head");
    const spineBone = vrm.humanoid?.getNormalizedBoneNode("spine");
    return (
      <>
        <primitive object={lookTargetRef.current} />
        <primitive object={vrm.scene} position={[0, yOffset, 0]} />
        <NikaGiftProps3D
          propType={activeProp}
          headBone={headBone}
          spineBone={spineBone}
        />
      </>
    );
  }
  if (rawGroup) {
    return <primitive object={rawGroup} position={[0, -0.1, 0]} />;
  }
  return (
    <ProceduralAnimeFallback
      avatarState={avatarState}
      emotion={emotion}
      audioPipeline={audioPipeline}
    />
  );
}

const Avatar3DCanvas: React.FC<Avatar3DCanvasProps> = (props) => {
  const camPos = useMemo<[number, number, number]>(
    () => (props.wireframeHolo ? [0, 1.37, 0.98] : [0, 1.35, 1.8]),
    [props.wireframeHolo]
  );
  const targetPos = useMemo<[number, number, number]>(
    () => (props.wireframeHolo ? [0, 1.37, 0] : [0, 1.2, 0]),
    [props.wireframeHolo]
  );

  return (
    <Canvas
      dpr={props.wireframeHolo ? 1 : [1, 1.25]}
      camera={{ position: camPos, fov: props.wireframeHolo ? 30 : 35 }}
      shadows={!props.wireframeHolo}
      gl={{
        alpha: true,
        antialias: !props.wireframeHolo,
        powerPreference: "high-performance",
        localClippingEnabled: true,
        preserveDrawingBuffer: true
      }}
      onCreated={({ gl }) => {
        gl.localClippingEnabled = true;
      }}
    >
      {!props.petMode && <color attach="background" args={["#07040f"]} />}
      <ambientLight intensity={0.85} />
      <directionalLight position={[2, 3, 2]} intensity={1.45} color="#e9d5ff" />
      <hemisphereLight args={["#22d3ee", "#a855f7", 0.65]} />
      <VRMModel {...props} />
      <OrbitControls target={targetPos} enablePan={false} minDistance={0.55} maxDistance={4.5} />
    </Canvas>
  );
};

export default Avatar3DCanvas;

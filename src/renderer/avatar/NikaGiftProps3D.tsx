import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type NikaGiftPropType =
  | "none"
  | "boxing_glove"
  | "ice_cube"
  | "doughnut"
  | "bat_wings"
  | "angel_wings"
  | "crown"
  | "galaxy"
  | "sunglasses"
  | "cap"
  | "fox_hat"
  | "wizard_hat"
  | "hat"
  | "revenge_target"
  | "splash";

interface NikaGiftProps3DProps {
  propType?: NikaGiftPropType | null;
  accentColor?: string;
  headBone?: THREE.Object3D | null;
  spineBone?: THREE.Object3D | null;
}

const HEAD_Y = 1.42;

const PROP_GLB_URLS = import.meta.glob("../assets/props/*.glb", {
  query: "?url",
  import: "default",
  eager: true
}) as Record<string, string>;

function getPropUrl(name: string): string | null {
  return PROP_GLB_URLS[`../assets/props/${name}.glb`] || null;
}

function useWireframeGlb(url: string | null, targetSize: number, color: string, opacity = 0.9) {
  const [model, setModel] = useState<THREE.Group | null>(null);

  useEffect(() => {
    if (!url) {
      setModel(null);
      return;
    }
    let active = true;
    const loader = new GLTFLoader();
    loader.load(
      url,
      (gltf) => {
        if (!active) return;
        const root = gltf.scene;
        const wireMat = new THREE.MeshBasicMaterial({
          color,
          wireframe: true,
          transparent: true,
          opacity,
          toneMapped: false
        });
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.material = wireMat;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
          }
        });

        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = targetSize / maxDim;
        root.scale.setScalar(scale);
        root.position.set(-center.x * scale, -center.y * scale, -center.z * scale);

        const wrapper = new THREE.Group();
        wrapper.add(root);
        setModel(wrapper);
      },
      undefined,
      () => {
        if (active) setModel(null);
      }
    );
    return () => {
      active = false;
    };
  }, [url, targetSize, color, opacity]);

  return model;
}

function WireframeGlbProp({
  url,
  targetSize,
  position,
  rotation = [0, 0, 0],
  color = "#22d3ee",
  opacity = 0.9,
  spinSpeed = 0,
  bobAmp = 0.008,
  punch = false,
  tiltWobble = false
}: {
  url: string | null;
  targetSize: number;
  position: [number, number, number];
  rotation?: [number, number, number];
  color?: string;
  opacity?: number;
  spinSpeed?: number;
  bobAmp?: number;
  punch?: boolean;
  tiltWobble?: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const model = useWireframeGlb(url, targetSize, color, opacity);

  useFrame((state) => {
    if (!groupRef.current) return;
    const t = state.clock.elapsedTime;
    if (spinSpeed !== 0) {
      groupRef.current.rotation.y = rotation[1] + t * spinSpeed;
    }
    if (tiltWobble) {
      groupRef.current.rotation.z = rotation[2] + Math.sin(t * 4.5) * 0.08;
    }
    if (punch) {
      const p = Math.max(0, Math.sin(t * 9.5));
      groupRef.current.position.x = position[0] - p * 0.24;
      groupRef.current.position.z = position[2] - p * 0.06;
      groupRef.current.rotation.z = rotation[2] + p * 0.18;
    } else {
      groupRef.current.position.y = position[1] + Math.sin(t * 3) * bobAmp;
    }
  });

  if (!model) return null;
  return (
    <group ref={groupRef} position={position} rotation={rotation}>
      <primitive object={model} />
    </group>
  );
}

function BonkOrbsClones({ color }: { color: string }) {
  const base = useWireframeGlb(getPropUrl("bonk_orbs"), 0.065, color, 0.95);
  const groupRef = useRef<THREE.Group>(null);
  const clones = useMemo(() => {
    if (!base) return [];
    return [0, 1, 2, 3].map((i) => {
      const c = base.clone();
      c.userData.angle = (i / 4) * Math.PI * 2;
      return c;
    });
  }, [base]);

  useFrame((state) => {
    if (!groupRef.current) return;
    const t = state.clock.elapsedTime;
    groupRef.current.children.forEach((child, i) => {
      const a = (i / 4) * Math.PI * 2 + t * 5.2;
      child.position.set(Math.cos(a) * 0.17, HEAD_Y + 0.19 + Math.sin(t * 6 + i) * 0.015, Math.sin(a) * 0.17);
      child.rotation.y = t * 4;
    });
  });

  if (clones.length === 0) return null;
  return (
    <group ref={groupRef}>
      {clones.map((c, idx) => (
        <primitive key={idx} object={c} />
      ))}
    </group>
  );
}

function SplashClones({ color }: { color: string }) {
  const base = useWireframeGlb(getPropUrl("splash"), 0.055, color, 0.9);
  const groupRef = useRef<THREE.Group>(null);
  const drops = useMemo(
    () =>
      Array.from({ length: 8 }, (_, i) => ({
        x: Math.cos((i / 8) * Math.PI * 2) * (0.17 + (i % 2) * 0.07),
        z: Math.sin((i / 8) * Math.PI * 2) * (0.17 + (i % 2) * 0.07),
        offset: (i % 4) * 0.25,
        scale: 0.75 + (i % 3) * 0.25
      })),
    []
  );
  const clones = useMemo(() => {
    if (!base) return [];
    return drops.map((d) => {
      const c = base.clone();
      c.scale.setScalar(d.scale);
      return c;
    });
  }, [base, drops]);

  useFrame((state) => {
    if (!groupRef.current) return;
    const t = state.clock.elapsedTime;
    groupRef.current.children.forEach((child, i) => {
      const d = drops[i];
      const fall = ((t * 1.45 + d.offset) % 1) * 0.55;
      child.position.set(d.x, HEAD_Y + 0.25 - fall, d.z);
      child.rotation.y = t * 2 + i;
    });
  });

  if (clones.length === 0) return null;
  return (
    <group ref={groupRef}>
      {clones.map((c, idx) => (
        <primitive key={idx} object={c} />
      ))}
    </group>
  );
}

export const NikaGiftProps3D: React.FC<NikaGiftProps3DProps> = ({
  propType,
  accentColor = "#f472b6",
  headBone,
  spineBone
}) => {
  if (!propType || propType === "none") return null;

  const attachHead = (node: React.ReactNode) => (headBone ? createPortal(node, headBone) : null);
  const attachSpine = (node: React.ReactNode) => (spineBone ? createPortal(node, spineBone) : null);

  switch (propType) {
    case "boxing_glove":
      return (
        <>
          <WireframeGlbProp
            url={getPropUrl("boxing_glove")}
            targetSize={0.22}
            position={[0.27, HEAD_Y + 0.01, 0.16]}
            rotation={[0, -Math.PI * 0.65, 0.12]}
            color="#fb7185"
            punch
          />
          <BonkOrbsClones color="#facc15" />
        </>
      );
    case "ice_cube":
      return (
        <WireframeGlbProp
          url={getPropUrl("ice_cube")}
          targetSize={0.44}
          position={[0, HEAD_Y - 0.04, 0]}
          color="#38bdf8"
          opacity={0.76}
          spinSpeed={0.35}
        />
      );
    case "doughnut":
      return (
        <WireframeGlbProp
          url={getPropUrl("doughnut")}
          targetSize={0.38}
          position={[0, HEAD_Y + 0.04, 0]}
          rotation={[Math.PI / 2.6, 0, 0]}
          color="#f472b6"
          spinSpeed={2.2}
        />
      );
    case "bat_wings":
      return attachSpine(
        <WireframeGlbProp
          url={getPropUrl("bat_wings")}
          targetSize={0.68}
          position={[0, 0.22, 0.14]}
          rotation={[0, Math.PI, 0]}
          color="#ef4444"
          tiltWobble
          bobAmp={0.01}
        />
      );
    case "angel_wings":
      return attachSpine(
        <WireframeGlbProp
          url={getPropUrl("angel_wings")}
          targetSize={0.82}
          position={[0, 0.22, 0.14]}
          rotation={[0, Math.PI, 0]}
          color="#fde68a"
          tiltWobble
          bobAmp={0.012}
        />
      );
    case "crown":
      return (
        <>
          {attachHead(
            <WireframeGlbProp
              url={getPropUrl("crown")}
              targetSize={0.2}
              position={[0, 0.215, 0]}
              rotation={[0, Math.PI, 0]}
              color="#facc15"
              spinSpeed={1.0}
              bobAmp={0.008}
            />
          )}
          <WireframeGlbProp
            url={getPropUrl("galaxy_rings")}
            targetSize={0.56}
            position={[0, HEAD_Y - 0.05, 0]}
            rotation={[0.25, 0, 0.15]}
            color="#facc15"
            spinSpeed={0.9}
            bobAmp={0.005}
          />
        </>
      );
    case "galaxy":
      return (
        <>
          {attachHead(
            <WireframeGlbProp
              url={getPropUrl("crown")}
              targetSize={0.21}
              position={[0, 0.215, 0]}
              rotation={[0, Math.PI, 0]}
              color="#c084fc"
              spinSpeed={1.5}
              bobAmp={0.008}
            />
          )}
          <WireframeGlbProp
            url={getPropUrl("galaxy_rings")}
            targetSize={0.62}
            position={[0, HEAD_Y - 0.05, 0]}
            rotation={[0.28, 0, -0.18]}
            color="#a855f7"
            spinSpeed={1.25}
            bobAmp={0.006}
          />
        </>
      );
    case "sunglasses":
      return attachHead(
        <WireframeGlbProp
          url={getPropUrl("sunglasses")}
          targetSize={0.165}
          position={[0, 0.064, -0.098]}
          rotation={[0, Math.PI, 0]}
          color="#22d3ee"
          bobAmp={0}
        />
      );
    case "cap":
      return attachHead(
        <WireframeGlbProp
          url={getPropUrl("cap")}
          targetSize={0.31}
          position={[0, 0.175, -0.015]}
          rotation={[0.08, Math.PI, -0.1]}
          color="#38bdf8"
          tiltWobble
          bobAmp={0}
        />
      );
    case "fox_hat":
      return attachHead(
        <WireframeGlbProp
          url={getPropUrl("fox_hat")}
          targetSize={0.28}
          position={[0, 0.165, -0.01]}
          rotation={[0.04, Math.PI, 0]}
          color="#fb923c"
          bobAmp={0.003}
        />
      );
    case "wizard_hat":
      return attachHead(
        <WireframeGlbProp
          url={getPropUrl("wizard_hat")}
          targetSize={0.34}
          position={[0, 0.22, 0]}
          rotation={[0.04, Math.PI, -0.06]}
          color="#a855f7"
          tiltWobble
          bobAmp={0.004}
        />
      );
    case "hat":
      return attachHead(
        <WireframeGlbProp
          url={getPropUrl("hat")}
          targetSize={0.32}
          position={[0, 0.17, -0.01]}
          rotation={[0.05, Math.PI, -0.05]}
          color="#f472b6"
          bobAmp={0.003}
        />
      );
    case "revenge_target":
      return (
        <WireframeGlbProp
          url={getPropUrl("revenge_target")}
          targetSize={0.36}
          position={[0, HEAD_Y, 0.16]}
          color="#ef4444"
          tiltWobble
          bobAmp={0.012}
        />
      );
    case "splash":
      return <SplashClones color={accentColor} />;
    default:
      return null;
  }
};

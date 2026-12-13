// The trade film's 3D scene: the vault as two lit reservoirs, the script as a
// ring of blue light, the venues, and value as streams of particles, with bloom
// and a slow camera per beat. It draws only geometry; every word and figure
// stays in the HTML around it. Loaded on demand by TradeFilm.
import { useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import * as THREE from "three";
import type { Beat, Node } from "../story/film";
import type { Clock } from "./TradeFilm";

type V3 = [number, number, number];
const AT: Record<Node | "gate" | "agent", V3> = {
  vault: [-3.6, 0, 0],
  gate: [0, 0, 0],
  agent: [0, 2.5, 0],
  sundae: [3.6, 1.45, 0],
  minswap: [3.6, -1.45, 0],
  book: [3.6, 0, 0],
};
const COL = { ada: new THREE.Color("#40d2ff"), usd: new THREE.Color("#5fdba4"), script: new THREE.Color("#6f9bff"), agent: new THREE.Color("#ffc46b"), venue: new THREE.Color("#b9a4ff") };
/** Where the camera sits and looks for each beat (scene coordinates, before the phone's turn). */
const SHOT: Record<string, { pos: V3; look: V3 }> = {
  vault: { pos: [-2.2, 0.9, 7.2], look: [-2.6, 0, 0] },
  propose: { pos: [-0.6, 1.6, 8.4], look: [0, 1, 0] },
  check: { pos: [0.6, 0.6, 6.2], look: [0, 0.3, 0] },
  out: { pos: [0.2, 0.4, 9.6], look: [0.4, 0, 0] },
  fill: { pos: [-0.2, -0.5, 9.6], look: [0, 0, 0] },
  settle: { pos: [-2.4, 0.3, 7.0], look: [-3, 0, 0] },
  book: { pos: [2.0, 0.8, 7.2], look: [2.8, 0, 0] },
  take: { pos: [0.4, 0.3, 9.4], look: [0.4, 0, 0] },
  gain: { pos: [-2.4, 0.5, 7.0], look: [-3, 0, 0] },
};

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
const span = (t: number, a: number, b: number) => ease((t - a) / (b - a));

/** Names under each part, placed in HTML over the canvas (scene coordinates). */
const LABELS: { key: string; text: string; node: Node | "gate" | "agent"; below: number; show?: "dex" | "book" }[] = [
  { key: "vault", text: "Vault", node: "vault", below: 2.2 },
  { key: "gate", text: "Vault script", node: "gate", below: 1.5 },
  { key: "agent", text: "Agent", node: "agent", below: 0.6 },
  { key: "sundae", text: "SundaeSwap", node: "sundae", below: 0.85, show: "dex" },
  { key: "minswap", text: "Minswap V2", node: "minswap", below: 0.85, show: "dex" },
  { key: "book", text: "Order book", node: "book", below: 1.2, show: "book" },
];
type Tags = React.MutableRefObject<Record<string, HTMLSpanElement | null>>;

export default function TradeFilm3D({ beats, beat, clock, vertical }: { beats: Beat[]; beat: number; clock: Clock; vertical: boolean }) {
  const tags: Tags = useRef({});
  return (
    <div className="tf-3d">
      <Canvas
        dpr={[1, 1.75]}
        camera={{ fov: vertical ? 58 : 38, position: [0, 0.5, 10], near: 0.1, far: 60 }}
        gl={{ antialias: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: false }}
        onCreated={({ gl }) => gl.setClearColor("#050a1c")}
      >
        <fog attach="fog" args={["#050a1c", 9, 22]} />
        <ambientLight intensity={0.15} />
        <Scene beats={beats} beat={beat} clock={clock} vertical={vertical} tags={tags} />
        <EffectComposer multisampling={0}>
          <Bloom mipmapBlur intensity={1.25} luminanceThreshold={0.18} luminanceSmoothing={0.2} radius={0.75} />
          <Vignette eskil={false} offset={0.2} darkness={0.75} />
        </EffectComposer>
      </Canvas>
      <div className="tf-tags" aria-hidden="true">
        {LABELS.map((l) => (
          <span key={l.key} className={`tf-tag3 is-${l.key}`} ref={(e) => void (tags.current[l.key] = e)}>
            {l.text}
          </span>
        ))}
      </div>
    </div>
  );
}

function Scene({ beats, beat, clock, vertical, tags }: { beats: Beat[]; beat: number; clock: Clock; vertical: boolean; tags: Tags }) {
  const root = useRef<THREE.Group>(null);
  const { camera, size } = useThree();
  const pv = useMemo(() => new THREE.Vector3(), []);
  const pc = useMemo(() => new THREE.Vector3(), []);
  const look = useRef(new THREE.Vector3(0, 0, 0));
  const tmp = useMemo(() => ({ p: new THREE.Vector3(), l: new THREE.Vector3() }), []);
  const turn = vertical ? -Math.PI / 2 : 0;
  const b = beats[beat]!;
  const max = useMemo(
    () => ({ ada: Number(beats.reduce((m, x) => (x.to.lovelace > m ? x.to.lovelace : m), 0n)) * 1.04, usd: Number(beats.reduce((m, x) => (x.to.token > m ? x.to.token : m), 0n)) * 1.04 }),
    [beats],
  );

  // A slow dolly towards each beat's shot, with a gentle drift on top.
  useFrame((state, dt) => {
    const s = SHOT[b.id] ?? SHOT.out!;
    const k = 1 - Math.exp(-dt * 0.9);
    const drift = Math.sin(state.clock.elapsedTime * 0.25) * 0.25;
    tmp.p.set(s.pos[0] + drift, s.pos[1], s.pos[2] + (vertical ? 2.2 : 0));
    tmp.l.set(...s.look);
    if (vertical) {
      tmp.p.set(tmp.p.y, -tmp.p.x, tmp.p.z);
      tmp.l.set(tmp.l.y, -tmp.l.x, tmp.l.z);
    }
    camera.position.lerp(tmp.p, k);
    look.current.lerp(tmp.l, k);
    camera.lookAt(look.current);
    camera.updateMatrixWorld();
    const g = root.current;
    if (!g) return;
    for (const l of LABELS) {
      const el = tags.current[l.key];
      if (!el) continue;
      // Below the part on screen, whichever way the scene is turned; hidden when the
      // part itself is out of shot, and kept inside the frame when it is near an edge.
      g.localToWorld(pv.set(...AT[l.node]));
      pc.copy(pv).project(camera);
      pv.y -= l.below;
      pv.project(camera);
      const inShot = Math.abs(pc.x) < 0.98 && Math.abs(pc.y) < 0.98 && pc.z < 1;
      const hw = el.offsetWidth / 2 + 8;
      const hh = el.offsetHeight / 2 + 6;
      const x = Math.min(size.width - hw, Math.max(hw, ((pv.x + 1) / 2) * size.width));
      const y = Math.min(size.height - hh, Math.max(hh, ((1 - pv.y) / 2) * size.height));
      const on = (!l.show || l.show === b.venues) && inShot;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      el.style.opacity = on ? "1" : "0";
    }
  });

  return (
    <group ref={root} rotation={[0, 0, turn]}>
      <Vault beat={b} clock={clock} max={max} turn={turn} />
      <Gate beat={b} clock={clock} turn={turn} />
      <Agent beat={b} clock={clock} />
      <Venues beat={b} />
      <Book beat={b} clock={clock} turn={turn} />
      {b.flows.map((f, i) => (
        <Stream key={`${b.id}-${i}`} from={AT[f.from]} to={AT[f.to]} back={f.to === "vault"} color={COL[f.asset]} clock={clock} lane={i} />
      ))}
      <Dust />
    </group>
  );
}

function Vault({ beat, clock, max, turn }: { beat: Beat; clock: Clock; max: { ada: number; usd: number }; turn: number }) {
  const fills = [useRef<THREE.Mesh>(null), useRef<THREE.Mesh>(null)];
  const crest = [useRef<THREE.MeshBasicMaterial>(null), useRef<THREE.MeshBasicMaterial>(null)];
  const H = 3.2;
  useFrame(() => {
    const t = clock.current.t;
    const p = span(t, 0.02, 0.35);
    const rising = beat.to.lovelace > beat.from.lovelace || beat.to.token > beat.from.token;
    (["lovelace", "token"] as const).forEach((k, i) => {
      const lv = (Number(beat.from[k]) + (Number(beat.to[k]) - Number(beat.from[k])) * p) / (i ? max.usd : max.ada);
      const m = fills[i]!.current;
      if (m) {
        m.scale.y = Math.max(0.001, lv);
        m.position.y = -H / 2 + (H * lv) / 2;
      }
      const c = crest[i]!.current;
      if (c) c.opacity = rising ? span(t, 0.2, 0.4) * (1 - 0.5 * span(t, 0.85, 1)) : 0;
    });
  });
  // On a phone the scene turns; the reservoirs turn back so they stay upright.
  return (
    <group position={AT.vault}>
      <group rotation={[0, 0, -turn]}>
        {[0, 1].map((i) => (
          <group key={i} position={[i ? 0.55 : -0.55, 0, 0]}>
            <mesh>
              <cylinderGeometry args={[0.42, 0.42, H, 40, 1, true]} />
              <meshStandardMaterial color="#9fb8ff" transparent opacity={0.08} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
            <mesh ref={fills[i]} position={[0, 0, 0]}>
              <cylinderGeometry args={[0.36, 0.36, H, 40]} />
              <meshStandardMaterial color={i ? COL.usd : COL.ada} emissive={i ? COL.usd : COL.ada} emissiveIntensity={1.6} toneMapped={false} />
            </mesh>
            <mesh position={[0, H / 2 + 0.02, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <torusGeometry args={[0.42, 0.015, 8, 48]} />
              <meshBasicMaterial color="#cfe0ff" transparent opacity={0.5} />
            </mesh>
            <mesh position={[0, -H / 2, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <torusGeometry args={[0.5, 0.03, 8, 48]} />
              <meshBasicMaterial color={i ? COL.usd : COL.ada} toneMapped={false} />
            </mesh>
            <mesh position={[0, H / 2 - 0.1, 0]}>
              <sphereGeometry args={[0.55, 24, 16]} />
              <meshBasicMaterial ref={crest[i]} color="#d8fff0" transparent opacity={0} toneMapped={false} />
            </mesh>
          </group>
        ))}
        <mesh position={[0, -H / 2 - 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[1.6, 64]} />
          <meshBasicMaterial color="#1b3a8a" transparent opacity={0.35} />
        </mesh>
      </group>
    </group>
  );
}

function Gate({ beat, clock, turn }: { beat: Beat; clock: Clock; turn: number }) {
  const ring = useRef<THREE.MeshStandardMaterial>(null);
  const inner = useRef<THREE.Group>(null);
  const check = useRef<THREE.Group>(null);
  const marks = [useRef<THREE.MeshBasicMaterial>(null), useRef<THREE.MeshBasicMaterial>(null)];
  useFrame((state, dt) => {
    const t = clock.current.t;
    const lit = beat.gate === "ok" ? 1 : beat.gate === "check" ? span(t, 0.1, 0.5) : 0.2;
    const on = beat.gate === "ok" ? 1 : beat.gate === "check" ? span(t, 0.45, 0.7) : 0;
    if (ring.current) ring.current.emissiveIntensity = 0.6 + 3.2 * lit;
    if (inner.current) inner.current.rotation.z += dt * (0.15 + 0.5 * lit);
    if (check.current) check.current.scale.setScalar(0.6 + 0.4 * on);
    marks.forEach((m) => m.current && (m.current.opacity = on));
    void state;
  });
  return (
    <group position={AT.gate}>
      <mesh>
        <torusGeometry args={[1.15, 0.06, 16, 96]} />
        <meshStandardMaterial ref={ring} color={COL.script} emissive={COL.script} emissiveIntensity={1} toneMapped={false} />
      </mesh>
      <group ref={inner}>
        {Array.from({ length: 24 }, (_, i) => (
          <mesh key={i} position={[Math.cos((i / 24) * Math.PI * 2) * 0.92, Math.sin((i / 24) * Math.PI * 2) * 0.92, 0]} rotation={[0, 0, (i / 24) * Math.PI * 2]}>
            <boxGeometry args={[0.03, 0.14, 0.03]} />
            <meshBasicMaterial color="#a9c1ff" transparent opacity={0.6} />
          </mesh>
        ))}
      </group>
      <group rotation={[0, 0, -turn]}>
        <group ref={check} position={[0, 0, 0.1]}>
          <mesh position={[-0.2, -0.08, 0]} rotation={[0, 0, Math.PI / 4]}>
            <boxGeometry args={[0.07, 0.34, 0.07]} />
            <meshBasicMaterial ref={marks[0]} color="#7dffc4" transparent opacity={0} toneMapped={false} />
          </mesh>
          <mesh position={[0.12, 0.08, 0]} rotation={[0, 0, -Math.PI / 5]}>
            <boxGeometry args={[0.07, 0.62, 0.07]} />
            <meshBasicMaterial ref={marks[1]} color="#7dffc4" transparent opacity={0} toneMapped={false} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

function Agent({ beat, clock }: { beat: Beat; clock: Clock }) {
  const core = useRef<THREE.MeshStandardMaterial>(null);
  const body = useRef<THREE.Mesh>(null);
  const tickets = [useRef<THREE.Mesh>(null), useRef<THREE.Mesh>(null)];
  useFrame((_, dt) => {
    const t = clock.current.t;
    if (core.current) core.current.emissiveIntensity = beat.agent ? 2.4 : 0.5;
    if (body.current) body.current.rotation.y += dt * 0.4;
    tickets.forEach((r, k) => {
      const m = r.current;
      if (!m) return;
      const show = beat.id === "propose" || beat.id === "check" || beat.id === "take";
      const p = beat.id === "propose" ? span(t, 0.15 + k * 0.1, 0.7 + k * 0.1) : 1;
      const fade = beat.id === "check" ? 1 - span(t, 0.7, 0.95) : beat.id === "take" ? 1 - span(t, 0.05, 0.3) : 1;
      m.visible = show && fade > 0.01;
      m.position.set(-0.25 + k * 0.5, AT.agent[1] * (1 - p), 0.2);
      m.scale.setScalar(Math.max(0.01, fade));
    });
  });
  return (
    <>
      <mesh ref={body} position={AT.agent}>
        <icosahedronGeometry args={[0.3, 1]} />
        <meshStandardMaterial ref={core} color={COL.agent} emissive={COL.agent} emissiveIntensity={2} toneMapped={false} flatShading />
      </mesh>
      {tickets.map((r, k) => (
        <mesh key={k} ref={r} visible={false}>
          <boxGeometry args={[0.32, 0.2, 0.04]} />
          <meshStandardMaterial color={COL.agent} emissive={COL.agent} emissiveIntensity={2.2} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function Venues({ beat }: { beat: Beat }) {
  const g = useRef<THREE.Group>(null);
  useFrame((state, dt) => {
    if (!g.current) return;
    const target = beat.venues === "dex" ? 1 : 0.001;
    const s = THREE.MathUtils.lerp(g.current.scale.x, target, 1 - Math.exp(-dt * 3));
    g.current.scale.setScalar(s);
    g.current.children.forEach((c, i) => (c.rotation.y = state.clock.elapsedTime * 0.3 + i));
  });
  return (
    <group ref={g} position={[AT.sundae[0], 0, 0]}>
      {(["sundae", "minswap"] as const).map((v) => {
        const active = beat.flows.some((f) => f.from === v || f.to === v);
        return (
          <group key={v} position={[0, AT[v][1], 0]}>
            <mesh>
              <octahedronGeometry args={[0.55, 0]} />
              <meshStandardMaterial color={COL.venue} emissive={COL.venue} emissiveIntensity={active ? 0.9 : 0.25} wireframe toneMapped={false} />
            </mesh>
            <mesh>
              <sphereGeometry args={[0.2, 20, 14]} />
              <meshStandardMaterial color={COL.venue} emissive={COL.venue} emissiveIntensity={active ? 3 : 0.8} toneMapped={false} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

function Book({ beat, clock, turn }: { beat: Beat; clock: Clock; turn: number }) {
  const g = useRef<THREE.Group>(null);
  const a = useRef<THREE.Mesh>(null);
  const bb = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    const t = clock.current.t;
    if (g.current) {
      const target = beat.venues === "book" ? 1 : 0.001;
      g.current.scale.setScalar(THREE.MathUtils.lerp(g.current.scale.x, target, 1 - Math.exp(-dt * 3)));
    }
    const cross = beat.id === "book" ? span(t, 0.2, 0.7) : 1;
    const taken = beat.id === "book" ? 0 : beat.id === "take" ? span(t, 0.55, 0.85) : 1;
    if (a.current) {
      a.current.position.x = -0.35 * (1 - cross);
      a.current.scale.set(1, 1, 1).multiplyScalar(1 - taken * 0.75);
    }
    if (bb.current) {
      bb.current.position.x = 0.35 * (1 - cross);
      bb.current.scale.set(1, 1, 1).multiplyScalar(1 - taken * 0.75);
    }
  });
  return (
    <group ref={g} position={AT.book} rotation={[0, 0, -turn]} scale={0.001}>
      {[-0.75, -0.45, 0.45, 0.75].map((y) => (
        <mesh key={y} position={[0, y, 0]}>
          <boxGeometry args={[1.5, 0.12, 0.05]} />
          <meshStandardMaterial color="#9fb8ff" emissive="#6f9bff" emissiveIntensity={0.25} transparent opacity={0.45} />
        </mesh>
      ))}
      <mesh ref={a} position={[0, 0.14, 0.05]}>
        <boxGeometry args={[1.6, 0.16, 0.06]} />
        <meshStandardMaterial color={COL.usd} emissive={COL.usd} emissiveIntensity={2.2} toneMapped={false} />
      </mesh>
      <mesh ref={bb} position={[0, -0.14, 0.05]}>
        <boxGeometry args={[1.6, 0.16, 0.06]} />
        <meshStandardMaterial color={COL.agent} emissive={COL.agent} emissiveIntensity={2.2} toneMapped={false} />
      </mesh>
    </group>
  );
}

let sprite: THREE.Texture | null = null;
function dot(): THREE.Texture {
  if (sprite) return sprite;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.8)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  sprite = new THREE.CanvasTexture(c);
  return sprite;
}

/** A stream of particles along a curve through the script's ring. */
function Stream({ from, to, back, color, clock, lane }: { from: V3; to: V3; back: boolean; color: THREE.Color; clock: Clock; lane: number }) {
  const N = 90;
  const pts = useRef<THREE.Points>(null);
  const curve = useMemo(() => {
    const bend = (back ? 0.45 : -0.45) + (lane > 1 ? (back ? 0.25 : -0.25) : 0);
    return new THREE.QuadraticBezierCurve3(new THREE.Vector3(...from), new THREE.Vector3(0, bend, back ? -0.35 : 0.35), new THREE.Vector3(...to));
  }, [from, to, back, lane]);
  const [pos, seed] = useMemo(() => [new Float32Array(N * 3), Float32Array.from({ length: N * 2 }, () => Math.random())], []);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame((state) => {
    const t = clock.current.t;
    const p = span(t, 0.08, 0.8);
    const time = state.clock.elapsedTime;
    for (let i = 0; i < N; i++) {
      const s = p * 1.6 - seed[i]! * 0.6;
      if (s <= 0 || s >= 1) {
        pos.set([0, -999, 0], i * 3);
        continue;
      }
      curve.getPoint(s, v);
      const w = 0.09 * Math.sin(s * Math.PI);
      pos[i * 3] = v.x + Math.sin(time * 2 + seed[N + i]! * 12) * w;
      pos[i * 3 + 1] = v.y + Math.cos(time * 2.3 + seed[i]! * 9) * w;
      pos[i * 3 + 2] = v.z + Math.sin(time * 1.7 + seed[N + i]! * 7) * w;
    }
    const geo = pts.current?.geometry;
    if (geo) (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  });
  return (
    <points ref={pts} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[pos, 3]} />
      </bufferGeometry>
      <pointsMaterial map={dot()} color={color} size={0.2} sizeAttenuation transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
    </points>
  );
}

/** A faint field of motes for depth. */
function Dust() {
  const geo = useMemo(() => {
    const n = 260;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      a[i * 3] = (Math.random() - 0.5) * 18;
      a[i * 3 + 1] = (Math.random() - 0.5) * 10;
      a[i * 3 + 2] = -Math.random() * 8 - 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(a, 3));
    return g;
  }, []);
  const ref = useRef<THREE.Points>(null);
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += dt * 0.01;
  });
  return (
    <points ref={ref} geometry={geo}>
      <pointsMaterial map={dot()} color="#6f9bff" size={0.06} transparent opacity={0.5} depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

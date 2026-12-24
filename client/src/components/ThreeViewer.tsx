import {
  useEffect,
  useRef,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface ThreeViewerHandle {
  resetView: () => void;
  zoom: (factor: number) => void;
  captureScreenshot: () => Promise<string | null>;
}

interface ThreeViewerProps {
  meshData: ParsedMeshData | null;
  dwg?: boolean;
  measuring?: boolean;
  onDistance?: (distance: number | null) => void;
  exploded?: boolean;
  section?: number | null;
  selection?: number | null;
  hidden?: ReadonlySet<number>;
  className?: string;
}

export interface ParsedMeshData {
  batched?: boolean;
  lines?: Float32Array;
  meshes: Array<{
    name: string;
    color?: [number, number, number];
    attributes: {
      position: { array: number[] | Float32Array };
      normal?: { array: number[] | Float32Array };
    };
    index: { array: number[] | Uint32Array };
  }>;
  root?: {
    name: string;
    meshes?: number[];
    children?: any[];
  };
}

const ThreeViewer = forwardRef<ThreeViewerHandle, ThreeViewerProps>(
  function ThreeViewer(
    {
      meshData,
      dwg,
      className,
      selection,
      hidden,
      exploded,
      section,
      measuring,
      onDistance,
    },
    ref
  ) {
    const bounds = useRef(new THREE.Box3());
    const geometryGroup = useRef<THREE.Group | null>(null);
    const parts = useRef<
      THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
    >([]);
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const animFrameRef = useRef<number>(0);
    // A stationary assembly should not redraw hundreds of parts every frame.
    const dirty = useRef(true);
    useEffect(() => { dirty.current = true; });

    // Size the view against the rendered assembly, including exploded offsets.
    const fit = useCallback(() => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      const group = geometryGroup.current;
      if (!camera || !controls || !group) return;
      const box = new THREE.Box3().setFromObject(group);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const extent = Math.max(size.x, size.y, size.z, 0.001);
      const floor = sceneRef.current!.getObjectByName("floor")!;
      floor.position.set(center.x, box.min.y - extent * 0.015, center.z);
      floor.scale.setScalar(extent / 130);
      const direction = dwg ? new THREE.Vector3(-0.64, 0.42, 0.82).normalize() : new THREE.Vector3(0.6, 0.5, 0.6);
      let distance = (extent * 1.85) / Math.min(1, camera.aspect);
      if (dwg) {
        const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
        const up = new THREE.Vector3().crossVectors(direction, right);
        const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        distance = extent * 0.5;
        // Fit the projected corners including their depth on narrow phones.
        for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
          const corner = new THREE.Vector3(x, y, z).multiply(size).multiplyScalar(0.5);
          const span = Math.max(Math.abs(corner.dot(right)) / camera.aspect, Math.abs(corner.dot(up)));
          distance = Math.max(distance, corner.dot(direction) + 1.13 * span / tan);
        }
      }
      controls.minDistance = extent * 0.005;
      controls.maxDistance = distance * 20;
      camera.near = extent * 0.0001;
      camera.far = controls.maxDistance * 2;
      camera.updateProjectionMatrix();
      camera.position.copy(direction).multiplyScalar(distance).add(center);
      controls.target.copy(center);
      controls.update();
      controls.saveState();
    }, [dwg]);

    useImperativeHandle(ref, () => ({
      resetView: () => controlsRef.current?.reset(),
      zoom: factor => {
        const controls = controlsRef.current;
        if (!controls) return;
        controls.object.position
          .sub(controls.target)
          .multiplyScalar(factor)
          .add(controls.target);
        controls.update();
      },
      captureScreenshot: async () => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        if (!renderer || !scene || !camera) return null;

        // Force render a frame and immediately capture
        renderer.render(scene, camera);
        try {
          const dataUrl = renderer.domElement.toDataURL("image/png");
          if (dataUrl && dataUrl.length > 500) {
            return dataUrl;
          }
        } catch (err) {
          console.warn("Three.js screenshot failed:", err);
        }
        return null;
      },
    }));

    const initScene = useCallback(() => {
      if (!containerRef.current) return;

      // Scene
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xe4ebf5);
      sceneRef.current = scene;

      // Grid
      const gridHelper = new THREE.GridHelper(500, 50, 0xa5b6cb, 0xcdd9e8);
      gridHelper.name = "floor";
      scene.add(gridHelper);

      // Camera
      const rect = containerRef.current.getBoundingClientRect();
      const camera = new THREE.PerspectiveCamera(
        45,
        rect.width / rect.height,
        0.1,
        10000
      );
      camera.position.set(200, 200, 200);
      camera.lookAt(0, 0, 0);
      cameraRef.current = camera;

      // Renderer with enhanced anti-aliasing
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      renderer.setSize(rect.width, rect.height);
      // Use higher pixel ratio for sharper rendering (up to 2x for retina-quality on standard displays)
      const dpr = Math.min(window.devicePixelRatio, 2);
      renderer.setPixelRatio(dpr > 1 ? dpr : 1.5);
      renderer.localClippingEnabled = true;
      const room = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(renderer);
      const lighting = pmrem.fromScene(room, 0.04);
      scene.environment = lighting.texture;
      scene.environmentIntensity = 0.65;
      room.dispose();
      pmrem.dispose();
      // Enable tone mapping for better visual quality
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      containerRef.current.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      // Controls
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.1;
      controls.rotateSpeed = 0.8;
      controls.zoomSpeed = 1.2;
      controls.panSpeed = 0.8;
      controls.minDistance = 1;
      controls.maxDistance = 5000;
      controls.addEventListener("change", () => { dirty.current = true; });
      controlsRef.current = controls;

      // Lights - improved lighting for smoother appearance
      const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
      scene.add(ambientLight);

      // Hemisphere light for natural ambient
      const hemiLight = new THREE.HemisphereLight(0xffffff, 0x8d8d8d, 0.3);
      hemiLight.position.set(0, 300, 0);
      scene.add(hemiLight);

      const dirLight1 = new THREE.DirectionalLight(0xffffff, 0.8);
      dirLight1.position.set(200, 300, 200);
      scene.add(dirLight1);

      const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.4);
      dirLight2.position.set(-200, 100, -200);
      scene.add(dirLight2);

      const dirLight3 = new THREE.DirectionalLight(0xffffff, 0.2);
      dirLight3.position.set(0, -100, 200);
      scene.add(dirLight3);

      // Animate
      const animate = () => {
        animFrameRef.current = requestAnimationFrame(animate);
        if (controls.update() || dirty.current) {
          renderer.render(scene, camera);
          dirty.current = false;
        }
      };
      animate();
      return () => lighting.dispose();
    }, []);

    // Handle resize
    useEffect(() => {
      const handleResize = () => {
        if (!containerRef.current || !rendererRef.current || !cameraRef.current)
          return;
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const oldAspect = cameraRef.current.aspect;
        cameraRef.current.aspect = rect.width / rect.height;
        if (Math.min(1, oldAspect) !== Math.min(1, cameraRef.current.aspect))
          fit();
        cameraRef.current.updateProjectionMatrix();
        dirty.current = true;
        rendererRef.current.setSize(rect.width, rect.height);
      };

      window.addEventListener("resize", handleResize);

      // Also use ResizeObserver for more reliable container size tracking
      let resizeObserver: ResizeObserver | null = null;
      if (containerRef.current) {
        resizeObserver = new ResizeObserver(() => {
          handleResize();
        });
        resizeObserver.observe(containerRef.current);
      }

      return () => {
        window.removeEventListener("resize", handleResize);
        resizeObserver?.disconnect();
      };
    }, [fit]);

    // Init scene
    useEffect(() => {
      const disposeLighting = initScene();
      return () => {
        cancelAnimationFrame(animFrameRef.current);
        disposeLighting?.();
        controlsRef.current?.dispose();
        const grid = sceneRef.current?.getObjectByName("floor") as
          THREE.GridHelper | undefined;
        grid?.dispose();
        rendererRef.current?.domElement.remove();
        rendererRef.current?.dispose();
      };
    }, [initScene]);

    // Load mesh data
    useEffect(() => {
      if (
        !meshData ||
        !sceneRef.current ||
        !cameraRef.current ||
        !controlsRef.current
      )
        return;

      const scene = sceneRef.current;
      const camera = cameraRef.current;
      const controls = controlsRef.current;

      const group = new THREE.Group();

      meshData.meshes.forEach(meshItem => {
        const geometry = new THREE.BufferGeometry();

        // Position
        const points = meshItem.attributes.position.array;
        const positions = points instanceof Float32Array ? points : new Float32Array(points);
        geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(positions, 3)
        );

        // Normal
        if (meshItem.attributes.normal) {
          const values = meshItem.attributes.normal.array;
          const normals = values instanceof Float32Array ? values : new Float32Array(values);
          geometry.setAttribute(
            "normal",
            new THREE.BufferAttribute(normals, 3)
          );
        }

        // Index
        if (meshItem.index && meshItem.index.array) {
          const values = meshItem.index.array;
          const indices = values instanceof Uint32Array ? values : new Uint32Array(values);
          geometry.setIndex(new THREE.BufferAttribute(indices, 1));
        }

        if (!meshItem.attributes.normal) geometry.computeVertexNormals();

        // Material - use MeshStandardMaterial for better quality with PBR
        let color = 0xa5b6d0;
        if (meshItem.color && meshItem.color.length === 3) {
          color = new THREE.Color(
            meshItem.color[0],
            meshItem.color[1],
            meshItem.color[2]
          ).getHex();
        }

        const material = new THREE.MeshStandardMaterial({
          color,
          metalness: 0.48,
          roughness: 0.32,
          side: THREE.DoubleSide,
          flatShading: false,
        });

        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.originalColor = color;
        parts.current.push(mesh);
        group.add(mesh);
      });

      let wire: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | undefined;
      if (meshData.lines?.length) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(meshData.lines, 3));
        wire = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
          color: 0x18345b, transparent: true, opacity: 0.55,
        }));
        group.add(wire);
      }
      geometryGroup.current = group;
      scene.add(group);

      bounds.current.setFromObject(group);
      return () => {
        geometryGroup.current = null;
        wire?.geometry.dispose();
        wire?.material.dispose();
        scene.remove(group);
        for (const part of parts.current) {
          part.geometry.dispose();
          part.material.dispose();
        }
        parts.current = [];
      };
    }, [meshData]);

    useEffect(() => {
      parts.current.forEach((part, i) => {
        part.visible = !hidden?.has(i);
        part.material.color.setHex(
          selection === i ? 0x146cff : part.userData.originalColor
        );
      });
    }, [meshData, selection, hidden]);

    useEffect(() => {
      const box = bounds.current;
      const center = box.getCenter(new THREE.Vector3());
      for (const part of parts.current) {
        if (exploded && part.geometry.boundingBox) {
          part.geometry.boundingBox
            .getCenter(part.position)
            .sub(center)
            .multiplyScalar(0.6);
        } else {
          part.position.set(0, 0, 0);
        }
      }
      fit();
    }, [meshData, exploded, fit]);

    useEffect(() => {
      const box = bounds.current;
      const planes =
        section == null
          ? []
          : [
              new THREE.Plane(
                new THREE.Vector3(-1, 0, 0),
                THREE.MathUtils.lerp(box.min.x, box.max.x, section / 100)
              ),
            ];
      for (const part of parts.current) part.material.clippingPlanes = planes;
    }, [meshData, section]);

    // Pick actual mesh surfaces. Keep annotation geometry out of the part list.
    useEffect(() => {
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      const canvas = rendererRef.current?.domElement;
      onDistance?.(null);
      if (!measuring || !scene || !camera || !canvas) return;
      const ray = new THREE.Raycaster();
      const points: THREE.Vector3[] = [];
      const geometry = new THREE.BufferGeometry();
      const markers = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({
          color: 0xff8420,
          size: 10,
          sizeAttenuation: false,
          depthTest: false,
        })
      );
      const line = new THREE.Line(
        geometry,
        new THREE.LineBasicMaterial({
          color: 0xff8420,
          depthTest: false,
        })
      );
      line.renderOrder = markers.renderOrder = 10;
      const start = new THREE.Vector2();
      const down = (e: PointerEvent) => start.set(e.clientX, e.clientY);
      const up = (e: PointerEvent) => {
        if (
          e.button !== 0 ||
          start.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 4
        )
          return;
        const rect = canvas.getBoundingClientRect();
        ray.setFromCamera(
          new THREE.Vector2(
            (2 * (e.clientX - rect.left)) / rect.width - 1,
            1 - (2 * (e.clientY - rect.top)) / rect.height
          ),
          camera
        );
        const hit = ray.intersectObjects(
          parts.current.filter(part => part.visible),
          false
        )[0];
        if (!hit) return;
        if (points.length === 2) points.length = 0;
        points.push(hit.point);
        geometry.setFromPoints(
          points.length === 1 ? [hit.point, hit.point] : points
        );
        geometry.computeBoundingSphere();
        dirty.current = true;
        scene.add(markers, line);
        onDistance?.(
          points.length === 2 ? points[0].distanceTo(points[1]) : null
        );
      };
      canvas.addEventListener("pointerdown", down);
      canvas.addEventListener("pointerup", up);
      return () => {
        canvas.removeEventListener("pointerdown", down);
        canvas.removeEventListener("pointerup", up);
        scene.remove(markers, line);
        geometry.dispose();
        markers.material.dispose();
        line.material.dispose();
      };
    }, [meshData, hidden, measuring, onDistance]);

    return (
      <div
        ref={containerRef}
        className={`w-full h-full ${className || ""}`}
        style={{ minHeight: "400px" }}
      />
    );
  }
);

export default ThreeViewer;

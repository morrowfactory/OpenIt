import type { ParsedMeshData } from "@/components/ThreeViewer";
import {
  getFileExtension,
  QUALITY_PRESETS,
  type MeshQuality,
} from "@/lib/fileMetadata";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import * as THREE from "three";

export {
  getFileExtension,
  QUALITY_PRESETS,
  type MeshQuality,
} from "@/lib/fileMetadata";

export const OCCT_WASM_URL =
  "/assets/vendor/v1/occt-import-js/occt-import-js.wasm";

let occtInstance: any = null;

async function getOcctInstance(): Promise<any> {
  if (occtInstance) return occtInstance;

  // Pre-fetch WASM as ArrayBuffer to avoid MIME type issues with instantiateStreaming
  const wasmResponse = await fetch(OCCT_WASM_URL);
  if (!wasmResponse.ok) {
    throw new Error(
      `3D 预览引擎加载失败：${wasmResponse.status} ${wasmResponse.statusText} (${OCCT_WASM_URL})`
    );
  }
  const wasmBinary = await wasmResponse.arrayBuffer();
  const magic = new Uint8Array(
    wasmBinary,
    0,
    Math.min(4, wasmBinary.byteLength)
  );
  if (
    magic.length !== 4 ||
    magic[0] !== 0x00 ||
    magic[1] !== 0x61 ||
    magic[2] !== 0x73 ||
    magic[3] !== 0x6d
  ) {
    const contentType = wasmResponse.headers.get("content-type") || "unknown";
    throw new Error(
      `3D 预览引擎响应不是有效的 WebAssembly（Content-Type: ${contentType}）`
    );
  }

  // Dynamic import of occt-import-js
  const occtimportjs = (await import("occt-import-js")).default;

  // Pass wasmBinary directly to bypass instantiateStreaming and avoid MIME errors
  occtInstance = await occtimportjs({
    wasmBinary: wasmBinary,
    locateFile: (filename: string) => {
      if (filename.endsWith(".wasm")) {
        return OCCT_WASM_URL;
      }
      return filename;
    },
  });

  return occtInstance;
}

export async function parseStepFile(
  fileBuffer: Uint8Array,
  quality: MeshQuality = "standard"
): Promise<ParsedMeshData> {
  const occt = await getOcctInstance();
  const preset = QUALITY_PRESETS[quality];
  const result = occt.ReadStepFile(fileBuffer, {
    linearUnit: "millimeter",
    linearDeflection: preset.linearDeflection,
    angularDeflection: preset.angularDeflection,
  });

  if (!result.success) {
    throw new Error("无法解析 STEP 文件，请检查文件是否完整，或重新导出后再试。");
  }

  return {
    meshes: result.meshes.map((mesh: any) => ({
      name: mesh.name || "unnamed",
      color: mesh.color || undefined,
      attributes: {
        position: { array: Array.from(mesh.attributes.position.array) },
        normal: mesh.attributes.normal
          ? { array: Array.from(mesh.attributes.normal.array) }
          : undefined,
      },
      index: { array: Array.from(mesh.index.array) },
    })),
    root: result.root,
  };
}

export function parseStlFile(fileBuffer: ArrayBuffer): ParsedMeshData {
  const loader = new STLLoader();
  const geometry = loader.parse(fileBuffer);

  const positions = Array.from(geometry.attributes.position.array);
  const normals = geometry.attributes.normal
    ? Array.from(geometry.attributes.normal.array)
    : undefined;

  // STL doesn't have indices by default, create them
  const indexArray: number[] = [];
  for (let i = 0; i < positions.length / 3; i++) {
    indexArray.push(i);
  }

  return {
    meshes: [
      {
        name: "STL Model",
        color: [0.6, 0.7, 0.8],
        attributes: {
          position: { array: positions },
          normal: normals ? { array: normals } : undefined,
        },
        index: { array: indexArray },
      },
    ],
  };
}

export function parseObjFile(text: string): ParsedMeshData {
  const loader = new OBJLoader();
  const group = loader.parse(text);
  const meshes: ParsedMeshData["meshes"] = [];

  group.traverse(child => {
    if (child instanceof THREE.Mesh) {
      const geometry = child.geometry as THREE.BufferGeometry;
      // Ensure geometry has computed normals
      if (!geometry.attributes.normal) {
        geometry.computeVertexNormals();
      }

      const positions = Array.from(geometry.attributes.position.array);
      const normals = geometry.attributes.normal
        ? Array.from(geometry.attributes.normal.array)
        : undefined;

      let indexArray: number[];
      if (geometry.index) {
        indexArray = Array.from(geometry.index.array);
      } else {
        indexArray = [];
        for (let i = 0; i < positions.length / 3; i++) {
          indexArray.push(i);
        }
      }

      // Try to get color from material
      let color: [number, number, number] | undefined;
      const mat = child.material as THREE.MeshPhongMaterial;
      if (mat && mat.color) {
        color = [mat.color.r, mat.color.g, mat.color.b];
      }

      meshes.push({
        name: child.name || "OBJ Mesh",
        color: color || [0.7, 0.7, 0.75],
        attributes: {
          position: { array: positions },
          normal: normals ? { array: normals } : undefined,
        },
        index: { array: indexArray },
      });
    }
  });

  if (meshes.length === 0) {
    throw new Error("OBJ 文件中未找到有效的网格数据");
  }

  return { meshes };
}

export function parse3mfFile(buffer: ArrayBuffer): ParsedMeshData {
  const loader = new ThreeMFLoader();
  const group = loader.parse(buffer);
  const meshes: ParsedMeshData["meshes"] = [];

  group.traverse(child => {
    if (child instanceof THREE.Mesh) {
      const geometry = child.geometry as THREE.BufferGeometry;
      if (!geometry.attributes.normal) {
        geometry.computeVertexNormals();
      }

      const positions = Array.from(geometry.attributes.position.array);
      const normals = geometry.attributes.normal
        ? Array.from(geometry.attributes.normal.array)
        : undefined;

      let indexArray: number[];
      if (geometry.index) {
        indexArray = Array.from(geometry.index.array);
      } else {
        indexArray = [];
        for (let i = 0; i < positions.length / 3; i++) {
          indexArray.push(i);
        }
      }

      // Try to get color from material
      let color: [number, number, number] | undefined;
      const mat = child.material as THREE.MeshPhongMaterial;
      if (mat && mat.color) {
        color = [mat.color.r, mat.color.g, mat.color.b];
      }

      meshes.push({
        name: child.name || "3MF Mesh",
        color: color || [0.6, 0.75, 0.8],
        attributes: {
          position: { array: positions },
          normal: normals ? { array: normals } : undefined,
        },
        index: { array: indexArray },
      });
    }
  });

  if (meshes.length === 0) {
    throw new Error("3MF 文件中未找到有效的网格数据");
  }

  return { meshes };
}

export async function parseIgesFile(
  fileBuffer: Uint8Array,
  quality: MeshQuality = "standard"
): Promise<ParsedMeshData> {
  const occt = await getOcctInstance();
  const preset = QUALITY_PRESETS[quality];
  const result = occt.ReadIgesFile(fileBuffer, {
    linearUnit: "millimeter",
    linearDeflection: preset.linearDeflection,
    angularDeflection: preset.angularDeflection,
  });

  if (!result.success) {
    throw new Error("Failed to parse IGES file");
  }

  return {
    meshes: result.meshes.map((mesh: any) => ({
      name: mesh.name || "unnamed",
      color: mesh.color || undefined,
      attributes: {
        position: { array: Array.from(mesh.attributes.position.array) },
        normal: mesh.attributes.normal
          ? { array: Array.from(mesh.attributes.normal.array) }
          : undefined,
      },
      index: { array: Array.from(mesh.index.array) },
    })),
    root: result.root,
  };
}

export async function parseFile(
  file: File,
  quality: MeshQuality = "standard"
): Promise<{ data: ParsedMeshData; parseTime: number }> {
  const ext = getFileExtension(file.name);
  const startTime = performance.now();

  if (ext === "stp" || ext === "step") {
    const buffer = await file.arrayBuffer();
    const data = await parseStepFile(new Uint8Array(buffer), quality);
    return { data, parseTime: performance.now() - startTime };
  } else if (ext === "stl") {
    const buffer = await file.arrayBuffer();
    const data = parseStlFile(buffer);
    return { data, parseTime: performance.now() - startTime };
  } else if (ext === "obj") {
    const text = await file.text();
    const data = parseObjFile(text);
    return { data, parseTime: performance.now() - startTime };
  } else if (ext === "3mf") {
    const buffer = await file.arrayBuffer();
    const data = parse3mfFile(buffer);
    return { data, parseTime: performance.now() - startTime };
  } else if (ext === "igs" || ext === "iges") {
    const buffer = await file.arrayBuffer();
    const data = await parseIgesFile(new Uint8Array(buffer), quality);
    return { data, parseTime: performance.now() - startTime };
  } else {
    throw new Error(
      `不支持的文件格式: .${ext}。请使用 .stp, .step, .stl, .obj, .3mf, .igs 或 .iges 文件。`
    );
  }
}

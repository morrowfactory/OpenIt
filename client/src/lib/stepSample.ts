import type { ParsedMeshData } from "@/components/ThreeViewer";
import type { MeshQuality } from "./fileMetadata";

function stepFile(source: string) {
  if (!source.startsWith("ISO-10303-21;") || !source.trimEnd().endsWith("END-ISO-10303-21;")) {
    throw new Error("Incomplete drive.step");
  }
  return new File([source], "drive.step");
}

export async function loadStepSample(quality: MeshQuality) {
  if (quality === "standard") {
    try {
      const response = await fetch("/studio/drive-preview.json");
      if (!response.ok) throw new Error(String(response.status));
      const { source, data }: { source: string; data: ParsedMeshData } = await response.json();
      if (!data.meshes.length || !data.meshes.every(mesh =>
        mesh.attributes.position.array.length && mesh.index.array.length
      )) {
        throw new Error("Empty drive.step preview");
      }
      return { file: stepFile(source), data };
    } catch (error) {
      console.warn("STEP sample preview unavailable, loading source", error);
    }
  }

  const response = await fetch("/studio/drive.step", { cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return { file: stepFile(await response.text()), data: undefined };
}

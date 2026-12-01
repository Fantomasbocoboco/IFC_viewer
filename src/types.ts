/** Geometria unita di un gruppo di elementi (opachi o trasparenti). */
export interface BatchData {
  positions: Float32Array;
  normals: Float32Array;
  /** RGBA per vertice */
  colors: Float32Array;
  /** expressID per vertice */
  ids: Float32Array;
  indices: Uint32Array;
  transparent: boolean;
}

/** Nodo dell'albero spaziale (compatto per il trasferimento dal worker). */
export interface TreeNode {
  /** expressID */
  id: number;
  /** tipo IFC, es. IfcWall */
  t: string;
  /** nome */
  n: string;
  c: TreeNode[];
}

export interface ModelInfo {
  fileName: string;
  schema: string;
  application: string;
  projectName: string;
  elementCount: number;
  triangleCount: number;
}

export interface LoadedModel {
  batches: BatchData[];
  /**
   * Intervalli per elemento, 6 interi per voce:
   * expressID, batch, primoVertice, numVertici, primoIndice, numIndici
   */
  ranges: Int32Array;
  /** tipo IFC -> elenco di expressID con geometria */
  categories: Record<string, number[]>;
  tree: TreeNode | null;
  info: ModelInfo;
}

export type PropRow = [string, string];

export interface PropGroup {
  title: string;
  rows: PropRow[];
}

export interface ElementProps {
  id: number;
  type: string;
  name: string;
  attributes: PropRow[];
  groups: PropGroup[];
}

export type WorkerRequest =
  | { cmd: 'open'; fileName: string; buffer: ArrayBuffer }
  | { cmd: 'props'; id: number; reqId: number };

export type WorkerEvent =
  | { ev: 'progress'; stage: string; p: number }
  | { ev: 'loaded'; model: LoadedModel }
  | { ev: 'props'; reqId: number; data: ElementProps | null }
  | { ev: 'error'; message: string; reqId?: number };

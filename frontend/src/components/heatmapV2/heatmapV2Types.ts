/** GET /v1/location/<id>/heatmap_v2/ (backend helper/heatmap_slices.py). Times: epoch ms. */

export type Quantity = 'diff' | 'sum' | 'wp' | 'ep';
export const QUANTITIES: Quantity[] = ['diff', 'sum', 'wp', 'ep'];
export type TimeMode = 'average' | 'animation' | 'difference';
export type Direction = 'd+' | 'd-';

export type V2Quality = {
  sigma: number | null;
  reference_sigma: number | null;
  samples: number;
  reference_samples: number;
};

export type V2Value = {
  /** The point's value of the frame (the reference's `dsp`). */
  dsp: number;
  samples: number;
  noise_std: number | null;
  quality: V2Quality;
};

export type V2Meta = {
  mode: TimeMode;
  from: number | null;
  to: number | null;
  requested?: number;
  requested_count?: number;
  available_count?: number;
  devices?: Record<string, number>;
  window_start?: number | null;
  direction?: Direction;
  start_t1?: number | null;
  start_t2?: number | null;
  count_t1?: number;
  count_t2?: number;
  quantity: Quantity;
  mean_ratio: boolean;
  value_label: string;
  value_unit: string;
  quality_unit: string;
  quality: {
    window_runs: number;
    minimum_samples: number;
    from: number | null;
    to: number | null;
    reference_from: number | null;
    reference_to: number | null;
    sigma_scale: number | null;
  };
};

export type V2Frame = { meta: V2Meta; values: Record<string, V2Value> };

export type V2Point = {
  /** sensor_order - the measure point's number. */
  nr: number;
  name: string | null;
  /** Pixel of the plan image. */
  px: number;
  py: number;
  x_m: number;
  y_m: number;
};

export type V2Plan = {
  id: number;
  name: string | null;
  url: string | null;
  width: number;
  height: number;
  meters_per_pixel: number;
  reference_x: number;
  reference_y: number;
  calibrated: boolean;
  /** [X0, X1, Y0, Y1]: metres of the image's left, right, bottom and top edge. */
  calibration: [number, number, number, number];
  /** The plan's heat limitations (Lageplan wizard): points normalized to the image (0..1, y down). */
  heat_limitations?: V2HeatLimit[];
};

export type V2HeatLimit = {
  id: string;
  name: string;
  kind: 'area' | 'cutout' | 'barrier';
  points: [number, number][];
};

export type Exclusions = { version: number; points: number[] };

export type V2Response = {
  location_id: number;
  project_type: number | null;
  drawing: 'surface' | 'circles';
  lageplan: V2Plan;
  points: V2Point[];
  exclusions: Exclusions;
  frames: V2Frame[];
};

export type V2Request = {
  mode: TimeMode;
  quantity: Quantity;
  count: number;
  ratio: boolean;
  /** average: [T]; animation: [from, to]; difference: [T1, T2]. */
  times: number[];
  direction: Direction;
  planId: number | null;
};

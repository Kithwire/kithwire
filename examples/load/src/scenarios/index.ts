import type { ScenarioId } from "../cli/run-options";
import { bigRoom } from "./big-room";
import { capacityRamp } from "./capacity-ramp";
import { noisyNeighbor } from "./noisy-neighbor";
import { reconnectStorm } from "./reconnect-storm";
import {
  agentStreams,
  connectStorm,
  readPath,
  soak,
  steady,
} from "./sustained";
import type { Scenario } from "./types";

export const SCENARIO_RUNNERS: Record<ScenarioId, Scenario> = {
  S1: connectStorm,
  S2: steady,
  S3: bigRoom,
  S4: agentStreams,
  S5: reconnectStorm,
  S6: readPath,
  S7: noisyNeighbor,
  S8: capacityRamp,
  S9: soak,
};

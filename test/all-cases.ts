import { type Case, coreCases } from "./cases.ts";
import type { Fx } from "./world.ts";

export const allCases = (fx: Fx): Case[] => [...coreCases(fx)];

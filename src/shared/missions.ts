/** The map of a mission folder: the part after the last dot, e.g. `chernarusplus` of `dayzOffline.chernarusplus`. */
export const mapOf = (mission: string) => mission.slice(mission.lastIndexOf('.') + 1).toLowerCase();

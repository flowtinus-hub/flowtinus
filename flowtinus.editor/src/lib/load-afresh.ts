/** a full load: nothing in memory outlives the change of session */
export const loadAfresh = (path: string) => window.location.replace(path);

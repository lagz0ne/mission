// Browser tests load the app's server files in the page on purpose; Vite's node:crypto
// stand-in throws at import. These names keep the import working and refuse only when used.
const refuse = (name: string) => (): never => {
  throw new Error(`node:crypto does not run in a browser test: ${name}`);
};

export const createHash = refuse("createHash");
export const createHmac = refuse("createHmac");
export const timingSafeEqual = refuse("timingSafeEqual");
export const randomBytes = refuse("randomBytes");
export const randomUUID = refuse("randomUUID");

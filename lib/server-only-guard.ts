// Importing this from a client bundle is a bug: these modules hold secrets.
if (typeof window !== "undefined") throw new Error("server-only module imported in the browser");
export {};

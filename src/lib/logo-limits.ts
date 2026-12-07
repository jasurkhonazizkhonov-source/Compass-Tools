// Shared by the upload form (browser) and the processing code (server), so it imports nothing.
// Below the 5 MB request limit of Server Actions (next.config.ts): a bigger file never reaches the server code and shows only a generic error.
export const MAX_LOGO_FILE_BYTES = 4 * 1024 * 1024; // 4MB

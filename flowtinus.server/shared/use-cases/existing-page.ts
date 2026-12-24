export const existingPage = (page: number, total: number, pageSize: number) => Math.min(page, Math.max(1, Math.ceil(total / pageSize)));

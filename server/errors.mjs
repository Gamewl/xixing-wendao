/**
 * API 错误类型。所有对外错误统一为：
 *   { "error": { "code": "...", "message": "中文提示", "fields"?: { "字段": "说明" } } }
 */
export class ApiError extends Error {
  /**
   * @param {number} status HTTP 状态码
   * @param {string} code 机器可读错误码
   * @param {string} message 中文提示（可直接展示给用户，不含敏感信息）
   * @param {{ fields?: Record<string, string>, headers?: Record<string, string> }} [extra]
   */
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = extra.fields;
    this.headers = extra.headers ?? {};
  }
}

/** 422 输入校验失败；fields 为「字段 -> 中文说明」，仅包含不敏感的信息。 */
export function validationError(fields, message = '输入内容不合法，请检查后重试') {
  return new ApiError(422, 'VALIDATION_ERROR', message, fields ? { fields } : {});
}

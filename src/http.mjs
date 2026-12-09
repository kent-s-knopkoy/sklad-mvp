import { createServer } from 'node:http';

export class DomainError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 32_768) throw new DomainError('INVALID_INPUT', 'Запрос слишком велик', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw new DomainError('INVALID_INPUT', 'Ожидался объект JSON');
  }
}

export function server(handler) {
  return createServer(async (request, response) => {
    try {
      await handler(request, response);
    } catch (error) {
      if (!(error instanceof DomainError)) console.error(error);
      if (!response.headersSent) {
        json(response, error.status ?? 500, {
          code: error.code && error instanceof DomainError ? error.code : 'INTERNAL_ERROR',
          message: error instanceof DomainError ? error.message : 'Внутренняя ошибка',
        });
      }
    }
  });
}

export async function call(base, path, body) {
  let response;
  try {
    response = await fetch(new URL(path, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Сервис временно недоступен', 503);
  }
  const result = await response.json();
  if (!response.ok) throw new DomainError(result.code, result.message, response.status);
  return result;
}

export function textField(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new DomainError('INVALID_INPUT', 'Проверьте поле «' + label + '»');
  }
  return value.trim();
}

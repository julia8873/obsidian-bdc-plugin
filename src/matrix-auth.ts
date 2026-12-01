/**
 * matrix-auth.ts
 * Autenticación silenciosa contra Matrix (Synapse) usando el login token
 * temporal generado por la Mapeo API (/v1/auth/matrix-token).
 */

import { requestUrl, RequestUrlResponse } from "obsidian";
import { MapeoClient } from "./mapeo-client";

export interface MatrixSession {
  accessToken: string;
  userId: string;
  deviceId?: string;
}

export class MatrixAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MatrixAuthError";
  }
}

/**
 * Realiza el flujo completo de login SSO por token:
 *   1. Pide un login_token temporal a Mapeo API (POST /v1/auth/matrix-token)
 *   2. Lo canjea en Synapse (POST /_matrix/client/v3/login con type="m.login.token")
 */
export async function loginToMatrix(
  mapeoClient: MapeoClient,
  synapseUrl: string,
  username: string,
  domain: string
): Promise<MatrixSession> {
  const cleanSynapseUrl = synapseUrl.replace(/\/$/, "");

  // 1. Obtener login_token de un solo uso desde Mapeo API
  const tokenResp = await mapeoClient.getMatrixLoginToken(username, domain);

  // 2. Canjear login_token en Synapse por un access_token real
  const loginUrl = `${cleanSynapseUrl}/_matrix/client/v3/login`;
  let res: RequestUrlResponse;
  try {
    res = await requestUrl({
      url: loginUrl,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "m.login.token",
        token: tokenResp.login_token,
      }),
      throw: false,
    });
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    throw new MatrixAuthError(`No se pudo conectar con Synapse (${loginUrl}): ${msg}`);
  }

  if (res.status < 200 || res.status >= 300) {
    throw new MatrixAuthError(`Error ${res.status} en login de Synapse: ${res.text}`);
  }

  const data = res.json as {
    access_token?: string;
    user_id?: string;
    device_id?: string;
  };

  if (!data.access_token || !data.user_id) {
    throw new MatrixAuthError("Synapse no devolvió access_token o user_id.");
  }

  return {
    accessToken: data.access_token,
    userId: data.user_id,
    deviceId: data.device_id,
  };
}

/**
 * Verifica que un access_token sigue siendo válido llamando a /_matrix/client/v3/account/whoami.
 */
export async function verifyMatrixToken(
  synapseUrl: string,
  accessToken: string
): Promise<{ valid: boolean; userId?: string; error?: string }> {
  if (!accessToken) {
    return { valid: false, error: "No hay token guardado." };
  }

  const cleanSynapseUrl = synapseUrl.replace(/\/$/, "");
  const url = `${cleanSynapseUrl}/_matrix/client/v3/account/whoami`;

  try {
    const res = await requestUrl({
      url,
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      throw: false,
    });

    if (res.status === 200 && res.json?.user_id) {
      return { valid: true, userId: res.json.user_id };
    }
    return { valid: false, error: `HTTP ${res.status}: ${res.text}` };
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return { valid: false, error: msg };
  }
}

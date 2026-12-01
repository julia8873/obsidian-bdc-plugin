/**
 * mapeo-client.ts
 * Wrapper de la Mapeo API del proyecto llm-wiki-assistant-unificado.
 * 
 * Endpoints utilizados:
 *   GET  /v1/mapeos?moodle_user_id=X&moodle_course_id=Y  → datos del mapeo
 *   POST /v1/auth/matrix-token                            → login token Matrix
 */

import { requestUrl, RequestUrlResponse } from "obsidian";

export interface MapeoData {
  id: number;
  moodle_user_id: number;
  moodle_course_id: number;
  moodle_username: string;
  moodle_course_name: string;
  matrix_room_id: string;
  repo_url: string;
  official_repo_url: string;
  git_provider: string;
  is_teacher: boolean;
  estado: string;
}

export interface MatrixTokenResponse {
  login_token: string;
  matrix_user_id: string;
  expires_in_ms: number;
}

export class MapeoClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MapeoClientError";
  }
}

export class MapeoClient {
  private apiUrl: string;
  private token: string;

  constructor(apiUrl: string, token: string) {
    this.apiUrl = apiUrl.replace(/\/$/, "");
    this.token = token;
  }

  private get authHeader(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
    };
  }

  /**
   * Obtiene el mapeo del alumno para un usuario y curso de Moodle.
   * Corresponde a: GET /v1/mapeos?moodle_user_id=X&moodle_course_id=Y
   */
  async getMapeo(moodleUserId: number, courseId: number): Promise<MapeoData> {
    const url = `${this.apiUrl}/v1/mapeos?moodle_user_id=${moodleUserId}&moodle_course_id=${courseId}`;

    let res: RequestUrlResponse;
    try {
      res = await requestUrl({
        url,
        method: "GET",
        headers: this.authHeader,
        throw: false,
      });
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      throw new MapeoClientError(`No se pudo conectar con la Mapeo API (${url}): ${msg}`);
    }

    if (res.status === 404) {
      throw new MapeoClientError(
        `No hay mapeo para usuario=${moodleUserId} y curso=${courseId}. ¿Has accedido al menos una vez al bloque BdC en Moodle?`
      );
    }
    if (res.status < 200 || res.status >= 300) {
      throw new MapeoClientError(`Error ${res.status} de la Mapeo API: ${res.text}`);
    }

    const list: MapeoData[] = res.json;
    if (!list.length) {
      throw new MapeoClientError(
        `No hay mapeo para usuario=${moodleUserId} y curso=${courseId}.`
      );
    }
    return list[0];
  }

  /**
   * Solicita un login token temporal de Matrix (válido 5 min, un solo uso).
   * Corresponde a: POST /v1/auth/matrix-token
   */
  async getMatrixLoginToken(username: string, domain: string): Promise<MatrixTokenResponse> {
    const url = `${this.apiUrl}/v1/auth/matrix-token`;

    let res: RequestUrlResponse;
    try {
      res = await requestUrl({
        url,
        method: "POST",
        headers: {
          ...this.authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username, domain }),
        throw: false,
      });
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      throw new MapeoClientError(`No se pudo conectar con la Mapeo API (${url}): ${msg}`);
    }

    if (res.status < 200 || res.status >= 300) {
      throw new MapeoClientError(`Error ${res.status} al obtener login token: ${res.text}`);
    }

    return res.json;
  }
}

/**
 * github-sync.ts
 * Sincronización bidireccional entre el repositorio GitHub y el vault de Obsidian.
 *
 * - pullFromGitHub(): descarga ficheros .md / .txt nuevos o modificados desde GitHub.
 * - pushToGitHub():   sube ficheros .md / .txt nuevos o modificados desde el vault a GitHub.
 *
 * Usa la GitHub Contents & Git Trees API mediante @octokit/rest.
 */

import { Octokit } from "@octokit/rest";
import { App, TFile, TFolder, normalizePath } from "obsidian";

export interface SyncResult {
  downloaded: string[];
  skipped: string[];
  errors: string[];
}

export interface PushResult {
  uploaded: string[];
  skipped: string[];
  conflicts: string[];
  errors: string[];
}

export interface LocalChange {
  repoPath: string;
  vaultPath: string;
  status: "new" | "modified";
}

interface GitHubTreeItem {
  path?: string;
  type?: string;
  sha?: string;
}

export class GitHubSync {
  private octokit: Octokit;
  private owner: string;
  private repo: string;
  private app: App;
  private vaultFolder: string;

  constructor(githubToken: string, repoUrl: string, app: App, vaultFolder: string) {
    this.octokit = new Octokit({ auth: githubToken });
    this.app = app;
    this.vaultFolder = vaultFolder.replace(/^\/|\/$/g, "");

    const match = repoUrl.match(/github\.com\/([^/]+)\/([^/]+?)(\.git)?$/);
    if (!match) throw new Error(`URL de repo GitHub no reconocida: ${repoUrl}`);
    this.owner = match[1];
    this.repo = match[2];
  }

  get repoLabel(): string {
    return `${this.owner}/${this.repo}`;
  }

  // ─── PULL (GitHub → Vault) ────────────────────────────────────

  async pullFromGitHub(onProgress?: (msg: string) => void): Promise<SyncResult> {
    const result: SyncResult = { downloaded: [], skipped: [], errors: [] };
    const index = await this.loadSyncIndex();

    onProgress?.("Consultando árbol del repositorio en GitHub…");
    const tree = await this.fetchRemoteTree();

    const mdFiles = tree.filter(
      (item) =>
        item.type === "blob" &&
        item.path &&
        this.isSyncablePath(item.path)
    );

    onProgress?.(`Encontrados ${mdFiles.length} ficheros en el repo.`);

    for (const item of mdFiles) {
      const remotePath = item.path!;
      const remoteSha = item.sha!;

      if (index[remotePath] === remoteSha) {
        result.skipped.push(remotePath);
        continue;
      }

      onProgress?.(`Descargando: ${remotePath}`);
      try {
        const content = await this.downloadFile(remotePath);
        const vaultPath = normalizePath(`${this.vaultFolder}/${remotePath}`);
        await this.writeToVault(vaultPath, content);
        index[remotePath] = remoteSha;
        result.downloaded.push(remotePath);
      } catch (e) {
        console.error(`[BdC Sync] Error descargando ${remotePath}:`, e);
        result.errors.push(`${remotePath}: ${e}`);
      }
    }

    await this.saveSyncIndex(index);
    return result;
  }

  // ─── PUSH (Vault → GitHub) ────────────────────────────────────

  /**
   * Lista los ficheros locales dentro de la carpeta de sincronización que han
   * sido creados o modificados respecto al último SHA conocido en .bdc-sync-index.json.
   */
  async getPendingLocalChanges(): Promise<LocalChange[]> {
    const index = await this.loadSyncIndex();
    const localFiles = this.getLocalSyncableFiles();
    const changes: LocalChange[] = [];

    for (const file of localFiles) {
      const repoPath = this.toRepoPath(file.path);
      const content = await this.app.vault.read(file);
      const localSha = await this.computeGitBlobSha(content);

      const knownSha = index[repoPath];
      if (!knownSha) {
        changes.push({ repoPath, vaultPath: file.path, status: "new" });
      } else if (knownSha !== localSha) {
        changes.push({ repoPath, vaultPath: file.path, status: "modified" });
      }
    }

    return changes;
  }

  /**
   * Sube a GitHub los ficheros locales nuevos o modificados.
   * Detecta conflictos si el fichero remoto cambió desde la última sincronización.
   */
  async pushToGitHub(
    commitMessage?: string,
    onProgress?: (msg: string) => void
  ): Promise<PushResult> {
    const result: PushResult = { uploaded: [], skipped: [], conflicts: [], errors: [] };
    const index = await this.loadSyncIndex();
    const localFiles = this.getLocalSyncableFiles();

    onProgress?.("Consultando estado remoto en GitHub…");
    const tree = await this.fetchRemoteTree();
    const remoteShaMap = new Map<string, string>();
    for (const item of tree) {
      if (item.type === "blob" && item.path && item.sha) {
        remoteShaMap.set(item.path, item.sha);
      }
    }

    const baseMsg =
      commitMessage?.trim() ||
      `Obsidian sync (${new Date().toISOString().slice(0, 16).replace("T", " ")})`;

    for (const file of localFiles) {
      const repoPath = this.toRepoPath(file.path);
      const content = await this.app.vault.read(file);
      const localSha = await this.computeGitBlobSha(content);
      const knownSha = index[repoPath];
      const remoteSha = remoteShaMap.get(repoPath);

      // Sin cambios locales respecto al último pull/push
      if (knownSha && knownSha === localSha) {
        result.skipped.push(repoPath);
        continue;
      }

      // Si el fichero ya coincide exactamente con el remoto, solo actualizamos el índice
      if (remoteSha && remoteSha === localSha) {
        index[repoPath] = remoteSha;
        result.skipped.push(repoPath);
        continue;
      }

      // Conflicto: el remoto cambió desde nuestro último pull Y nosotros también lo editamos
      if (remoteSha && knownSha && remoteSha !== knownSha) {
        result.conflicts.push(repoPath);
        continue;
      }

      onProgress?.(`Subiendo: ${repoPath}`);
      try {
        const newSha = await this.uploadFile(
          repoPath,
          content,
          `${baseMsg}: ${repoPath}`,
          remoteSha
        );
        index[repoPath] = newSha;
        result.uploaded.push(repoPath);
      } catch (e) {
        console.error(`[BdC Push] Error subiendo ${repoPath}:`, e);
        result.errors.push(`${repoPath}: ${e}`);
      }
    }

    await this.saveSyncIndex(index);
    return result;
  }

  // ─── Helpers privados ──────────────────────────────────────────

  private isSyncablePath(path: string): boolean {
    const fileName = path.split("/").pop() ?? "";
    if (fileName.startsWith(".")) return false;
    return path.endsWith(".md") || path.endsWith(".txt");
  }

  private getLocalSyncableFiles(): TFile[] {
    const prefix = `${this.vaultFolder}/`;
    return this.app.vault
      .getFiles()
      .filter((f) => f.path.startsWith(prefix) && this.isSyncablePath(f.path));
  }

  private toRepoPath(vaultPath: string): string {
    const prefix = `${this.vaultFolder}/`;
    return vaultPath.startsWith(prefix) ? vaultPath.slice(prefix.length) : vaultPath;
  }

  private async fetchRemoteTree(): Promise<GitHubTreeItem[]> {
    try {
      const { data } = await this.octokit.git.getTree({
        owner: this.owner,
        repo: this.repo,
        tree_sha: "HEAD",
        recursive: "1",
      });
      return data.tree;
    } catch (e) {
      throw new Error(`No se pudo leer el árbol del repo ${this.repoLabel}: ${e}`);
    }
  }

  private async downloadFile(path: string): Promise<string> {
    const { data } = await this.octokit.repos.getContent({
      owner: this.owner,
      repo: this.repo,
      path,
    });

    if (Array.isArray(data) || data.type !== "file") {
      throw new Error(`${path} no es un fichero individual`);
    }

    const base64 = (data as { content: string }).content.replace(/\n/g, "");
    return this.fromBase64Utf8(base64);
  }

  private async uploadFile(
    path: string,
    content: string,
    message: string,
    sha?: string
  ): Promise<string> {
    const { data } = await this.octokit.repos.createOrUpdateFileContents({
      owner: this.owner,
      repo: this.repo,
      path,
      message,
      content: this.toBase64Utf8(content),
      sha,
    });
    return data.content?.sha ?? (await this.computeGitBlobSha(content));
  }

  private async writeToVault(vaultPath: string, content: string): Promise<void> {
    const existing = this.app.vault.getAbstractFileByPath(vaultPath);

    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
    } else {
      const dir = vaultPath.substring(0, vaultPath.lastIndexOf("/"));
      if (dir && !(this.app.vault.getAbstractFileByPath(dir) instanceof TFolder)) {
        await this.app.vault.createFolder(dir);
      }
      await this.app.vault.create(vaultPath, content);
    }
  }

  /**
   * Calcula el SHA-1 exacto de un blob Git ("blob <bytes>\0<contenido>")
   * para poder comparar ficheros locales directamente con los SHAs de GitHub.
   */
  private async computeGitBlobSha(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const bodyBytes = encoder.encode(content);
    const headerBytes = encoder.encode(`blob ${bodyBytes.byteLength}\0`);
    const combined = new Uint8Array(headerBytes.byteLength + bodyBytes.byteLength);
    combined.set(headerBytes, 0);
    combined.set(bodyBytes, headerBytes.byteLength);

    const hashBuffer = await crypto.subtle.digest("SHA-1", combined);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  private toBase64Utf8(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  private fromBase64Utf8(base64: string): string {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  private get syncIndexPath(): string {
    return normalizePath(`${this.vaultFolder}/.bdc-sync-index.json`);
  }

  private async loadSyncIndex(): Promise<Record<string, string>> {
    const adapter = this.app.vault.adapter;
    try {
      if (await adapter.exists(this.syncIndexPath)) {
        const raw = await adapter.read(this.syncIndexPath);
        return JSON.parse(raw);
      }
    } catch {
      return {};
    }
    return {};
  }

  private async saveSyncIndex(index: Record<string, string>): Promise<void> {
    const content = JSON.stringify(index, null, 2);
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(this.vaultFolder))) {
      await adapter.mkdir(this.vaultFolder);
    }
    await adapter.write(this.syncIndexPath, content);
  }
}

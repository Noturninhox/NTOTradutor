'use strict';
// Acesso aos arquivos do jogo com backup automático e restauração.
const fs = require('./fsx');
const path = require('path');

const BACKUP_DIR = 'NTO_Tradutor_Backup';

class GameContext {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.backupRoot = path.join(this.dir, BACKUP_DIR);
    this.manifestPath = path.join(this.backupRoot, 'manifest.json');
    this.manifest = { modified: [], added: [], removed: [], createdAt: null };
    if (fs.existsSync(this.manifestPath)) {
      try { this.manifest = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')); } catch { /* manifesto corrompido */ }
    }
  }

  abs(rel) { return path.join(this.dir, rel); }
  backupPath(rel) { return path.join(this.backupRoot, 'files', rel); }
  norm(rel) { return rel.split(path.sep).join('/'); }

  hasBackup() { return fs.existsSync(this.manifestPath) && (this.manifest.modified.length + this.manifest.added.length + this.manifest.removed.length + (this.manifest.addedDirs || []).length) > 0; }

  // Sempre devolve o conteúdo ORIGINAL (do backup, se o arquivo já foi alterado).
  readFile(rel) {
    const b = this.backupPath(rel);
    if (fs.existsSync(b)) return fs.readFileSync(b);
    return fs.readFileSync(this.abs(rel));
  }
  originalPath(rel) {
    const b = this.backupPath(rel);
    return fs.existsSync(b) ? b : this.abs(rel);
  }
  exists(rel) {
    if (this.manifest.added.includes(this.norm(rel))) return false;
    return fs.existsSync(this.backupPath(rel)) || fs.existsSync(this.abs(rel));
  }

  // Lista arquivos originais (inclui os que foram movidos para o backup, ignora os que o app criou).
  list(relDir = '', { recursive = true, filter = null } = {}) {
    const out = new Set();
    const added = new Set(this.manifest.added);
    const walk = (base, rel, depth) => {
      let ents;
      try { ents = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const r = rel ? path.join(rel, e.name) : e.name;
        if (base === this.dir && depth === 0 && relDir === '' && e.name === BACKUP_DIR) continue;
        if (e.isDirectory()) { if (recursive && depth < 12) walk(base, r, depth + 1); }
        else if (e.isFile()) {
          const n = this.norm(r);
          if (added.has(n)) continue;
          if (!filter || filter(n)) out.add(n);
        }
      }
    };
    walk(this.dir, relDir, 0);
    const bfiles = path.join(this.backupRoot, 'files');
    if (fs.existsSync(bfiles)) walk(bfiles, relDir, 0);
    // caminhos devolvidos relativos a relDir
    const prefix = relDir ? this.norm(relDir).replace(/\/+$/, '') + '/' : '';
    return [...out].map(f => (prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f)).sort();
  }

  _saveManifest() {
    fs.mkdirSync(this.backupRoot, { recursive: true });
    if (!this.manifest.createdAt) this.manifest.createdAt = new Date().toISOString();
    fs.writeFileSync(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    const readme = path.join(this.backupRoot, 'LEIA-ME.txt');
    if (!fs.existsSync(readme)) {
      fs.writeFileSync(readme, 'Backup dos arquivos originais criado pelo NTO Tradutor.\r\nUse o botão "Restaurar original" no app para desfazer a tradução.\r\nNão apague esta pasta se quiser poder voltar ao jogo original.\r\n');
    }
  }

  _backup(rel) {
    const n = this.norm(rel);
    if (this.manifest.modified.includes(n) || this.manifest.removed.includes(n) || this.manifest.added.includes(n)) return;
    const src = this.abs(rel);
    if (fs.existsSync(src)) {
      const dst = this.backupPath(rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      this.manifest.modified.push(n);
    } else {
      this.manifest.added.push(n);
    }
    this._saveManifest();
  }

  writeFile(rel, data) {
    this._backup(rel);
    const dst = this.abs(rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
  }

  // Registra um arquivo que o próprio jogo vai gerar a partir dos nossos (ex.: .rpyc), para apagar na restauração.
  trackAdded(rel) {
    const n = this.norm(rel);
    if (fs.existsSync(this.abs(rel)) && !this.manifest.added.includes(n)) return;
    if (!this.manifest.added.includes(n)) { this.manifest.added.push(n); this._saveManifest(); }
  }

  // Pasta inteira criada pelo app (ex.: BepInEx): na restauração é apagada com tudo que o jogo gerou dentro.
  trackAddedDir(rel) {
    const n = this.norm(rel);
    if (fs.existsSync(this.abs(rel)) && !(this.manifest.addedDirs || []).includes(n)) return false;
    this.manifest.addedDirs = this.manifest.addedDirs || [];
    if (!this.manifest.addedDirs.includes(n)) { this.manifest.addedDirs.push(n); this._saveManifest(); }
    return true;
  }

  copyIn(srcAbs, rel) {
    this._backup(rel);
    const dst = this.abs(rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(srcAbs, dst);
  }

  // Move o arquivo para o backup (ex.: arquivo .rgss3a que precisa sair para o jogo ler os dados soltos).
  removeFile(rel) {
    const n = this.norm(rel);
    const src = this.abs(rel);
    if (!fs.existsSync(src)) return;
    if (this.manifest.added.includes(n)) { fs.unlinkSync(src); this.manifest.added = this.manifest.added.filter(x => x !== n); this._saveManifest(); return; }
    if (!this.manifest.modified.includes(n) && !this.manifest.removed.includes(n)) {
      const dst = this.backupPath(rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      try { fs.renameSync(src, dst); } catch { fs.copyFileSync(src, dst); fs.unlinkSync(src); }
      this.manifest.removed.push(n);
    } else {
      fs.unlinkSync(src);
      if (this.manifest.modified.includes(n)) {
        this.manifest.modified = this.manifest.modified.filter(x => x !== n);
        this.manifest.removed.push(n);
      }
    }
    this._saveManifest();
  }

  restore() {
    const m = this.manifest;
    try { require('@electron/asar').uncacheAll(); } catch { /* opcional */ }
    for (const n of m.added) { const p = this.abs(n); if (fs.existsSync(p)) fs.unlinkSync(p); }
    for (const n of m.addedDirs || []) fs.rmSync(this.abs(n), { recursive: true, force: true });
    for (const n of [...m.modified, ...m.removed]) {
      const b = this.backupPath(n);
      if (fs.existsSync(b)) {
        const dst = this.abs(n);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(b, dst);
      }
    }
    // limpa pastas vazias que o app criou
    const dirs = new Set(m.added.map(n => path.dirname(n)).filter(d => d && d !== '.'));
    [...dirs].sort((a, b) => b.length - a.length).forEach(d => {
      let cur = d;
      while (cur && cur !== '.') {
        try { fs.rmdirSync(this.abs(cur)); } catch { break; }
        cur = path.dirname(cur);
      }
    });
    fs.rmSync(this.backupRoot, { recursive: true, force: true });
    const count = m.added.length + m.modified.length + m.removed.length;
    this.manifest = { modified: [], added: [], removed: [], addedDirs: [], createdAt: null };
    return count;
  }
}

module.exports = { GameContext, BACKUP_DIR };

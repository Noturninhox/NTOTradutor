'use strict';
// Dentro do Electron o "fs" comum trata arquivos .asar como pastas; para mexer em jogos usamos o fs original.
module.exports = process.versions.electron ? require('original-fs') : require('fs');

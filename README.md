# A-Sync

Aplicativo Electron para navegar pelo armazenamento interno de dispositivos Android e copiar arquivos para o computador usando ADB.

## Requisitos

- Node.js (versão LTS recomendada)
- npm
- Android com **Depuração USB** habilitada e computador autorizado no aviso exibido pelo telefone
- Linux: o projeto inclui o ADB Linux x86_64 em `platform-tools/adb`
- macOS: instale o Android Platform Tools com `brew install android-platform-tools`

## Executar em desenvolvimento

Na raiz do projeto:

```bash
npm install
npm start
```

No macOS, se o ADB instalado pelo Homebrew não for encontrado automaticamente, confirme que `adb` funciona no Terminal:

```bash
adb version
adb devices
```

No Linux, se necessário, dê permissão de execução ao ADB incluído:

```bash
chmod +x platform-tools/adb
```

## Usar

1. No Android, habilite as Opções do desenvolvedor e a Depuração USB.
2. Conecte o aparelho ao computador com um cabo USB que transmita dados.
3. Desbloqueie o aparelho e aceite a autorização de depuração USB.
4. No A-Sync, clique em atualizar dispositivos, se necessário.
5. Navegue pelas pastas em **Armazenamento Android**. A raiz apresentada é `/sdcard`, normalmente correspondente a `/storage/emulated/0`.
6. Escolha uma pasta local e clique em **Sincronizar**.

A navegação e a sincronização trabalham com o armazenamento compartilhado do usuário. O Android pode restringir o acesso a diretórios privados de aplicativos, especialmente em `Android/data` e `Android/obb`, dependendo da versão do Android e do fabricante.

## Comportamento da sincronização

- **Seleção:** marque itens na lista. Pastas marcadas são copiadas recursivamente. Sem seleção, são copiados os arquivos da pasta aberta (sem subpastas).
- **Nunca sobrescreve:** um arquivo existente nunca é substituído, truncado ou removido. A cópia é gravada com criação exclusiva (hard link / `COPYFILE_EXCL`), mesmo em condição de corrida.
- **SHA-256 por caminho:** o arquivo é baixado para `.async_tmp/` no destino e comparado com o arquivo **no mesmo caminho relativo**. Hash igual: ignora. Hash diferente: aplica a política de conflito (Configurações): manter os dois (`nome_copy.ext`, `nome_copy_2.ext`...), ignorar ou cancelar.
- **Estrutura preservada:** `Documents/contratos/a.pdf` vira `<destino>/Documents/contratos/a.pdf` (relativo à pasta aberta).
- **Links simbólicos** nunca são seguidos nem copiados; são ignorados e registrados.
- **Metadados:** tamanho, datas (criação/modificação/acesso, `null` quando o Android não informa) e SHA-256. A data de modificação original é preservada no arquivo copiado.

### Dados do aplicativo (`userData`)

| Arquivo | Conteúdo |
|---|---|
| `history/operations.jsonl` | Histórico de operações (JSON Lines; schema em `data/schemas/operation.schema.json`) |
| `metadata/files.json` | Identidade de cada arquivo (`deviceId` + caminho original) e as versões (SHA-256) já vistas |

O histórico de **operações** e o de **versões** são separados de propósito: copiar o mesmo conteúdo várias vezes não cria versões novas. Isso prepara o recurso de snapshots (futuro `snapshots/objects/<sha256>`), que ainda **não** está implementado.

## Arquitetura

```
main.js / preload.js / src/        Electron (IPC e interface)
core/                              Sem dependência de Electron ou DOM
  android.js                       ADB: listagem, stat, pull, normalização de caminhos
  file-metadata.js                 Metadados Android/locais
  file-hash.js                     SHA-256 (stream)
  conflict-manager.js              Política de conflitos e gravação exclusiva
  copy-engine.js                   Orquestra a cópia
  operation-history.js             Histórico JSONL
  file-index.js                    Identidade + versões (base dos snapshots)
tests/core.test.js                 npm test
```

## Testes

```bash
npm test
```

## Gerar instalador

macOS:

```bash
npm run build:mac
```

Linux:

```bash
npm run build:linux
```

Os artefatos são gerados em `dist/`.

### ADB no macOS

O ZIP original do projeto continha um executável ADB Linux. Ele não pode ser executado no macOS. O aplicativo atualizado procura ADB em `platform-tools/mac/adb`, em caminhos comuns do Homebrew/Android SDK e, por último, no `PATH` do sistema. Portanto, para executar no macOS, instale o ADB nativo (`brew install android-platform-tools`).

Para empacotar uma versão macOS autocontida, coloque o executável ADB macOS correspondente em `platform-tools/mac/adb` antes de gerar o instalador.
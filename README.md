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
6. Escolha uma pasta local e clique em **Sincronizar pasta atual**.

A navegação e a sincronização trabalham com o armazenamento compartilhado do usuário. O Android pode restringir o acesso a diretórios privados de aplicativos, especialmente em `Android/data` e `Android/obb`, dependendo da versão do Android e do fabricante.

## Comportamento da sincronização

- Copia os arquivos da pasta Android atualmente aberta.
- Não percorre subpastas nesta versão.
- Compara SHA-256 para evitar copiar novamente um arquivo com conteúdo idêntico já existente no destino.
- Se já existir um arquivo com o mesmo nome, mas conteúdo diferente, salva uma cópia com sufixo para não sobrescrever o original.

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

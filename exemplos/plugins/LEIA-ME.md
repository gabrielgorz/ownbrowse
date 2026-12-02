# Como escrever um plugin

Um plugin é **uma pasta** (ou um repositório git) com um `plugin.json` na raiz. Os dois plugins ao lado são modelos: copie um e mude.

- `tema-grafite/`: só CSS. Permissão `interface.estilo`.
- `atalhos-web/`: comandos na barra de comandos. Permissões `comandos`, `abas.ler`, `abas.controlar`.
- `painel-relogio/`: um painel, uma página `.html` do plugin numa aba isolada (sem rede, sem acesso ao navegador). Permissão `paineis`.

Regras:

1. Declare **só** as permissões de que precisa. A pessoa lê cada uma antes de instalar.
2. O código roda **sem rede, sem arquivos e sem Node**. Só existe `plugin.aoComando`, `plugin.mensagem`, `plugin.abas.ativa/abrir/navegar`.
3. Não dá para instalar sem a revisão da pessoa, e **mudar um arquivo depois de aprovado desliga o plugin** até ela revisar de novo.
4. Para ver o que a pessoa verá, sem instalar nada: `navegador --revisar-plugin <pasta ou https do git>`.
5. Para compartilhar: um repositório git público. A pessoa instala colando o endereço `https` na barra de comandos ("Instalar plugin…").

O guia completo (formato do manifesto, tabela de permissões, API) está em `AGENTS.md`, na pasta de configuração.

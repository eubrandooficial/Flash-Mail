# FlashMail

E-mails temporários e gratuitos para cadastros rápidos entre amigos. Site estático (HTML, CSS e JavaScript), sem servidor próprio. Não use para burlar banimentos nem para criar contas em massa.

## Como publicar no GitHub Pages

1. No GitHub, crie um repositório **público** chamado `flashmail`.
2. Use "Add file", depois "Upload files", e envie os cinco arquivos para a raiz. Confirme o commit.
3. Abra "Settings", depois "Pages". Em "Source", escolha "Deploy from a branch", branch `main`, pasta `/ (root)`, e salve.
4. Aguarde alguns minutos e acesse `https://<usuario>.github.io/flashmail/`.

## Uso

"Novo e-mail" cria um endereço (um a cada 10 minutos). Clique em um endereço da lista para alternar. As mensagens são verificadas a cada 10 segundos com a aba visível. Só a primeira página de mensagens é exibida, e anexos aparecem apenas pelo nome.

"Esquecer senhas após revalidar" apaga a senha depois do próximo login. Se o token deixar de valer, o endereço aparece como expirado.

## Segurança e limitações

- O cooldown de 10 minutos roda no navegador e pode ser burlado limpando o `localStorage`. **Não é um controle de segurança real.**
- Contas inativas do Mail.tm expiram em cerca de 7 dias. O serviço também limita requisições por IP, então amigos na mesma rede dividem o limite.
- Todos os sites em `<usuario>.github.io` compartilham o mesmo `localStorage`. **Não hospede na mesma conta do GitHub Pages um projeto em que você não confie**: ele poderia ler senhas e tokens.
- Senhas e tokens ficam sem criptografia no `localStorage`. Não use o FlashMail em computador compartilhado.
- **Não use para cadastros críticos**: banco, governo, recuperação de contas importantes ou verificação em duas etapas (2FA).
- O conteúdo dos e-mails vem de terceiros. A sanitização reduz riscos, mas não é garantia absoluta. Não clique em links suspeitos.
- Imagens externas ficam bloqueadas por padrão. Ao mostrá-las, o remetente pode saber que o e-mail foi aberto.
- O GitHub Pages não permite configurar cabeçalhos. Os navegadores ignoram `frame-ancestors` e `X-Content-Type-Options` em `<meta>`; a proteção contra frames é feita em `icons.js`.
- O FlashMail não tem servidor nem estatísticas. O navegador fala com o GitHub Pages (que hospeda os arquivos), com a API do Mail.tm e, se você mostrar imagens ou abrir links, com os sites de terceiros envolvidos.

## Créditos

Serviço de e-mail: [mail.tm](https://mail.tm), usado por meio da API pública.

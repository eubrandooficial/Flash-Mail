# FlashMail

E-mails temporários e gratuitos para cadastros rápidos entre amigos. Site estático, sem servidor próprio. Não use para burlar banimentos nem para criar contas em massa.

## Publicação

Envie os arquivos para a raiz de um repositório público e, em "Settings" e depois "Pages", escolha "Deploy from a branch", `main`, `/ (root)`. O site fica em `https://<usuario>.github.io/<repositorio>/`.

## Segurança e limitações

- **Quem souber o endereço consegue ler a caixa.** O Guerrilla Mail não usa senha.
- As mensagens são apagadas pelo serviço depois de cerca de 1 hora. Anexos não são exibidos.
- O cooldown de 10 minutos roda no navegador e pode ser burlado limpando o `localStorage`. Não é controle de segurança real.
- Todos os sites em `<usuario>.github.io` compartilham o mesmo `localStorage`. Não hospede na mesma conta um projeto em que você não confie.
- O token de sessão fica no `localStorage` e é enviado na URL das chamadas à API, como o serviço documenta.
- Não use para banco, governo, recuperação de contas ou 2FA.
- A sanitização das mensagens reduz riscos, mas não é garantia. Não clique em links suspeitos.
- Imagens ficam bloqueadas por padrão. Ao mostrá-las, o remetente pode saber que o e-mail foi aberto.
- O `frame-ancestors` e o `X-Content-Type-Options` em `<meta>` são ignorados pelo navegador.

## Créditos

Serviço de e-mail: [Guerrilla Mail](https://www.guerrillamail.com).

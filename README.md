# Unknown Mail

Interface moderna de e-mail temporário descartável construída com **HTML, CSS e JavaScript puros**, hospedável em qualquer servidor estático ou GitHub Pages.

Integrado à infraestrutura pública **MailDrop GraphQL** com filtragem antispam Heluna.

## Vantagens da Arquitetura
- **Zero Backend / Serverless:** Roda 100% no navegador do usuário via CORS.
- **Segurança com Alias:** Utiliza o mecanismo `altinbox` do MailDrop para gerar endereços com hash reverso, dificultando que terceiros descubram a caixa original.
- **Anti-Rastreamento:** Bloqueio por padrão de imagens externas e pixels espiões.
- **OLED Dark Mode & Tiffany Green:** Interface responsiva desenhada sob medida para celulares.

## Publicação no GitHub Pages
1. Suba os arquivos para um repositório no GitHub.
2. Acesse **Settings > Pages**.
3. Selecione o branch `main` e a pasta `/ (root)`.
4. Salve e acesse o site imediatamente.
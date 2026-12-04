# Lysy — PWA (aplicativo instalável)

Esta pasta é o protótipo do Lysy como **PWA**: um site que pode ser instalado no celular como um aplicativo, com ícone na tela inicial, tela cheia e funcionamento offline.

O conteúdo é o mesmo do Figma: as telas e os componentes são as exportações SVG 1:1 dos temas claro e escuro, e a prototipagem (reações, transições, variáveis e animações) vem dos dados lidos do arquivo.

## Como publicar

Um PWA só é instalável quando servido por **HTTPS**. Use uma destas opções gratuitas.

**Netlify (mais fácil)**
1. Acesse https://app.netlify.com/drop.
2. Arraste esta pasta `pwa` inteira para a página.
3. O Netlify gera um endereço `https://…netlify.app`.

**GitHub Pages (sem marca d'água)**
1. Crie um repositório **público** no GitHub.
2. Envie o **conteúdo** desta pasta (não a pasta em si) para a raiz do repositório, incluindo o arquivo `.nojekyll`.
3. Em Settings › Pages, escolha "Deploy from a branch", branch `main`, pasta `/ (root)` e clique em Save.
4. O endereço será `https://<seu-usuario>.github.io/<repositorio>/`.

## Como instalar no celular

- **Android (Chrome):** abra o endereço e toque em "Instalar app" ou, no menu ⋮, em "Adicionar à tela inicial".
- **iPhone (Safari):** abra o endereço, toque em Compartilhar e depois em "Adicionar à Tela de Início".

## O que muda em relação à versão web

- **Tela cheia no celular.** No computador, o app aparece na moldura de 430×932.
- **Funciona offline** depois da primeira abertura: todas as telas, componentes, imagens e fontes ficam guardados no aparelho.
- **Botão ou gesto "voltar" do Android:** executa o "Voltar" da prototipagem e fecha sobreposições, como a gaveta. Na primeira tela, sai do app.
- **Ícone e nome:** "Lysy", com o logo do próprio Figma.

## Para testar no computador

```bash
python3 -m http.server 8000
```

Depois abra `http://localhost:8000`. O `localhost` também permite o modo offline.

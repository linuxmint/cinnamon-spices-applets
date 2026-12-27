# Metro Menu

Menu iniciar para o Cinnamon, em estilo Metro (tiles planos que seguem a cor do tema) e em estilos clássicos.

## Instalar, atualizar e remover

    bash install-metro-menu.sh               # instala (ou atualiza) e recarrega o Cinnamon
    bash install-metro-menu.sh --no-reload   # não recarrega o Cinnamon no final
    bash install-metro-menu.sh --uninstall   # remove o applet (use --purge para apagar também as configurações)

Instalação manual: extraia esta pasta em `~/.local/share/cinnamon/applets/metro-menu@marcos/`,
recarregue o Cinnamon (Alt+F2, `r`) e adicione o applet em Applets.

## Estilos

Escolha em **Configurações > Geral > "Aparência do menu"** ou no ícone de camiseta do próprio menu:

- **Metro**: só tiles. **Windows 10**: lista de apps + tiles.
- **Clássico – 1 coluna**: lista de itens com faixa vertical; Programas, Fixados, Recentes, Locais e Mais usados abrem numa coluna ao lado (ou no mesmo lugar, com "Voltar", se o menu for estreito).
- **Clássico – 2 colunas** e **Windows 7**: o mesmo menu; muda só a foto do perfil (na coluna da direita ou saindo pelo topo).
- **Windows 8.1 – tela cheia** e **Windows 11**: veja a seção "Tela cheia (8.1) e Windows 11" mais abaixo.

A janela de aparência também escolhe as **cores** (Vivas, Tons do tema, Monocromático, Cinza, Escala de cinza) e a **foto** (Metro e Windows 10), e guarda **skins** (estilo + cores + foto).

## Forma e transparência

Em **Configurações > Aparência**: tiles **planos** (padrão) ou **arredondados**, e a **opacidade do fundo do menu** (30 a 100%). A transparência usa a cor de fundo do tema; o desfoque (blur) ainda não existe.

## Widgets

Em **Configurações > Widgets** você liga tiles vivos: **Relógio e calendário** (hora, data e a semana; clique abre o mês com setas), **Notas** e **Tarefas** (clique abre a janela de edição). Eles entram no começo dos tiles, em tamanho largo, e se comportam como qualquer tile: arrastar, cor, grupo, tile médio/largo. Para remover, desligue o interruptor ou use "Remover widget" no botão direito. O widget **Clima** usa o Open-Meteo (gratuito, sem chave) e fica desligado por padrão. Ele só acessa a internet com o widget ligado e uma cidade escolhida, em Configurações > Widgets: envia o nome da cidade ao serviço de coordenadas e as coordenadas ao serviço de previsão, por meio do `curl`, no máximo a cada 30 minutos e com o menu aberto (o serviço vê o seu endereço IP). O tile mostra o céu do momento como fundo (estrelas e lua à noite, nuvens, chuva, neve, sol), com texto que sempre cabe: o médio mostra o essencial e o largo acrescenta sensação, umidade, vento e os próximos dias. A janela mostra também as próximas horas, chance de chuva, nascer e pôr do sol e a fase da lua. O clique abre uma janela com fundo animado conforme o tempo, o dia ou a noite e a estação do ano (pelo hemisfério; perto do equador não há estação marcada). A animação pode ser desligada e usa cerca de 25 quadros por segundo só enquanto a janela está aberta.

O fundo do tile do clima tem três opções (Configurações > Widgets > Clima): o **céu do momento** (padrão), a **cor dos outros tiles com os efeitos** (estrelas, lua, nuvens, chuva) ou a **cor dos outros tiles sem efeitos**.

O widget **Player de música** mostra o que está tocando e tem os botões de anterior, tocar/pausar e próxima. Ele funciona com qualquer player que fale MPRIS (Spotify, Rhythmbox, VLC, navegadores...) e só conversa com o barramento local do sistema: não usa a internet. Consulta a cada 2 segundos, só com o menu aberto e com o tile na tela. Clicar no tile traz o player para a frente.

O widget **Fotos** mostra as fotos de uma pasta, uma de cada vez (padrão: a pasta Imagens; troca a cada 30 segundos, em ordem aleatória; tudo isso nas configurações). Só usa arquivos locais e só lê a pasta escolhida, sem entrar nas subpastas (jpg, png e webp, até 400 fotos). Para não pesar o menu, a lista da pasta e a leitura das fotos rodam em segundo plano e cada foto vira uma miniatura pequena guardada em `~/.cache/metro-menu/photos` (no máximo 80; pode apagar a pasta quando quiser). A troca só acontece com o menu aberto. Clicar no tile abre a foto atual no visualizador padrão.

As notas e tarefas ficam só no seu computador (nas configurações do applet) e entram no backup.

## Desempenho e diagnóstico

O menu guarda em cache o que não muda a cada abertura: a lista de apps (refeita só quando instalam ou removem algo), a foto do perfil, as cores do tema e a transparência (refeitas só quando você muda a opção ou o tema). As datas e horas são montadas sem `Intl`, que no GJS custa caro. A busca do clima roda depois que o menu já apareceu, e dados novos do clima atualizam só o tile, sem redesenhar o menu.

Se o menu ainda abrir devagar, ligue **Configurações > Geral > Diagnóstico**, abra o menu algumas vezes e olhe o arquivo `~/.cache/metro-menu/tempos.txt`. Cada linha mostra o tempo de cada etapa da abertura, o tempo até o primeiro quadro pintado e quantas vezes o menu foi desenhado. Desligue depois: com o diagnóstico desligado, nada é medido nem gravado.

## Tela cheia (8.1) e Windows 11

Em **Layouts do menu** há dois estilos a mais:

- **Windows 8.1 – tela cheia:** o menu ocupa a área útil da tela. Os tiles ficam em grupos que correm na horizontal (colunas de 2 tiles de largura, como a tela Iniciar do 8.1), com o número de linhas conforme a altura da tela. A roda do mouse anda para os lados, e as setas do teclado vão ao tile mais próximo na direção. O botão de seta para baixo abre a tela de **Aplicativos**, em colunas. A pesquisa fica no alto, ao lado da conta, dos layouts, das configurações e da energia. Todos os widgets funcionam nos tiles, e aqui existe o **tile grande (2×2)** (botão direito > "Tile grande"): o relógio mostra o mês inteiro, o clima mostra previsão e as próximas horas, e notas, tarefas, player e fotos ganham espaço. Fora da tela cheia o tile grande vale como largo. O fundo é um degradê escuro com o tom do tema ou o **papel de parede** da área de trabalho (Configurações > Aparência > Modo Windows 8.1); a opacidade do menu vale para o fundo. O papel de parede vira uma imagem do tamanho da tela, em cache (`~/.cache/metro-menu/photos`).
- **Windows 11:** painel centralizado acima do painel do sistema, com a pesquisa no alto, os apps **fixados** em grade, os **recomendados** (os que você mais abre) e a barra da conta e da energia embaixo. Fixados, recomendados, recentes e a lista de todos os apps funcionam como nos outros estilos (botão direito e botão do meio incluídos). Arraste um app fixado para a vaga de outro para reordenar. Os widgets de tile não aparecem nesse estilo.

Nesses dois estilos o tamanho do menu é fixo (sem arrastar as bordas), e o estilo do menu continua trocável pelo botão de layouts da barra.

## Recursos

- **Pesquisa**: apps (sem acento, por relevância), páginas das configurações do Cinnamon, ações do sistema (bloquear, suspender, reiniciar, desligar, sair), pastas e arquivos (Tracker, locate ou find), calculadora (`2+2*5`) e busca na web.
- **Tiles**: aplicativos, pastas e arquivos (botão do meio em qualquer resultado, lista de locais ou recentes); arraste para reordenar; botão do meio (ou três dedos) fixa/desafixa; botão direito (ou dois dedos) abre as opções: ações do app, fixar no menu e no painel, tile largo, cor do tile.
- **Grupos de tiles**: botão direito num tile fixado > "Iniciar um grupo a partir daqui…" põe um título antes dele; o grupo vai até o próximo título. Clique no título para renomear ou remover. Arrastar um tile para a vaga do primeiro tile de um grupo faz ele entrar no começo desse grupo.
- **Mais usados**: apps abertos 2 vezes ou mais (a contagem fica só nas configurações do applet).
- **Redimensionar**: arraste a borda direita (largura) e a de cima (altura).
- **Teclado**: seta para baixo na pesquisa vai ao primeiro item; setas movem o foco entre tiles e itens; Esc limpa a pesquisa e depois fecha.
- **Backup**: Configurações > Geral, ou clique direito no botão do painel. O arquivo fica em `Documentos/metro-menu-backup.json`.

## Clique direito no botão do painel

Ícone do botão (modelos com desenho), Aparência do menu, Backup, Sobre, restaurar padrões, limpar histórico de uso.

## Problemas?

Abra o Looking Glass (Alt+F2, `lg`) e veja as abas **Errors** e **Log**. O applet escreve ali linhas começando com `[metro-menu]`.

## Créditos

Ideia, design e testes: Marcos.

<!-- mm:begin -->
## Créditos e fontes de dados

* Dados de clima por [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), gratuito para uso não comercial.
* O restante foi escrito para este applet.

## Licença

O Metro Menu é distribuído sob a [Licença MIT](LICENSE).

<!-- mm:end -->

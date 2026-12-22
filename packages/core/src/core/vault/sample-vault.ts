import { createMemoryVault, type FileContent, type MemoryVault } from "./memory-vault.ts";
import { COFFEE_BEANS_JPG, COFFEE_CUP_PNG, STEAM_GIF } from "./sample-images.ts";

/**
 * The sample note, a fixture for tests and screenshots: about two thousand characters of real-sounding
 * writing that touches every case the editor has to get right (frontmatter,
 * headings, mixed Chinese and English, emphasis, inline code, highlight and
 * strikethrough, dividers (one right under a paragraph), a table, lists
 * (nested, ordered, with continuation lines), task lines (done, not done,
 * nested), quotes (nested, with a list and a callout), a code block, long wrapping
 * paragraphs, line breaks, runs of blank lines, and Markdown that is not
 * rendered yet).
 */
export const SAMPLE_NOTE = `---
title: 在咖啡店寫字的一年
tags:
  - 寫作
  - 咖啡店
created: 2026-03-14
---
# 在咖啡店寫字的一年

去年秋天開始，我每個星期六早上都帶著筆電去巷口那家咖啡店，點一杯熱的 Flat White，坐在靠窗的位置寫兩個小時。一開始只是想逃離家裡的雜事，後來發現，換一個地方坐下來，腦袋好像也跟著換了一個頻道。這篇筆記想整理一下這一年學到的事，也算是給明年的自己一份備忘。

## 為什麼是週六早上

週六早上的咖啡店有一種很特別的安靜：上班族還沒出門，觀光客還沒到，店裡只有咖啡機的蒸氣聲和幾個跟我一樣抱著筆電的人。這種時候寫東西，**不會有人期待你馬上回訊息**，也不會有會議突然跳出來。我把手機調成勿擾模式，放進包包最裡面，只留一本紙本筆記和一支筆在桌上，萬一想到不屬於這篇文章的念頭，就先寫在紙上，回家再整理。

有人問我為什麼不在家寫就好。我想了很久，答案大概是：*在家裡，我是一個要洗衣服、要回信、要決定晚餐吃什麼的人；在咖啡店，我只是一個寫字的人。*角色變簡單了，要做的事也跟著變簡單。

## 工具

### 筆電與編輯器

我用的是一台用了五年的 MacBook Air，鍵盤已經有點磨亮，但打起字來還是很順手。編輯器試過很多種，最後留下來的條件只有三個：打開就能寫、檔案是純文字的 Markdown、中文輸入法不會出錯。最後一點聽起來理所當然，實際上卻是最難找的。很多編輯器在注音選字的時候會吃掉字、跳游標，或者在你按 Enter 選字的瞬間多換一行，這種小問題一天遇到幾次，寫作的心情就全沒了。

檔案我都放在一個叫 \`notes/\` 的資料夾裡，每篇筆記的檔名就是標題，例如 \`notes/在咖啡店寫字的一年.md\`。偶爾需要在筆記裡貼一小段指令，像是 \`git log --oneline\`，就用反引號包起來，讓它和正文分開。

長一點的指令就放進程式碼區塊，裡面的 \`#\`、\`-\`、\`**\` 都照原樣顯示：

\`\`\`sh
# 每個星期六寫完之後備份一次
git add notes/ && git commit -m "**週六**的筆記"
- 這行不是清單
rsync -av --delete ~/notes/ /Volumes/backup/notes/ --exclude ".DS_Store" --exclude "*.tmp" --exclude ".obsidian/workspace.json"
\`\`\`

### 紙本筆記

紙本筆記是給「還沒想清楚」的東西用的。我發現自己在紙上畫箭頭、圈關鍵字的時候，比在螢幕上打字更容易看出想法之間的關係。等到結構差不多了，再搬到筆電上寫成完整的句子。

## 一年下來的幾個習慣

- 先寫，再改。第一遍只管把話說完，不回頭修句子。
- 每篇筆記至少留一個問題給下一次的自己。
- 讀到好的段落就抄下來，附上出處，例如 [William Zinsser 的 On Writing Well](https://example.com/on-writing-well)。
- 跟今天有關的零碎念頭，丟進 [[每日筆記]]，不要硬塞進正在寫的文章；讀書心得放 [[讀書筆記|書單]]，寫法的規則見 [[寫作指南#標點]]。

每個星期六早上的流程大概是這樣：

1. 到店裡先點咖啡，等咖啡的時候打開上週留下的問題。
2. 寫兩個小時，中間只起身一次。
   如果那天特別順，就不起身，一口氣寫到時間到。
3. 收拾以前，花五分鐘列下週要寫的東西：
   - 還沒寫完的段落
     - 卡住的地方，寫下卡在哪裡
   - 這週讀到、想回應的文章
10. 最後一步編了第十號，看看兩位數的編號會不會對齊。

帶去咖啡店的東西：

* 筆電和充電器
+ 一本紙本筆記
	- 用 Tab 縮排的一支筆

明年想做的事，做完一件就勾一件：

- [x] 把這一年的筆記整理成一個資料夾
- [ ] 每個月寫一篇比較長的文章，大約三、四千字，題目先不設限，寫完就勾起來
  - [X] 先列出十個可能的題目
  - [ ] 挑出第一篇的題目
- [ ] 找一家**週日**也開的咖啡店

這些習慣都不是一開始就有的，而是寫壞了很多次以後慢慢留下來的。尤其是第一條，我花了大半年才真的做到：以前每寫一句就想回頭改，一個早上過去，只留下三段反覆修改到失去生氣的文字。後來我強迫自己第一遍只准往前寫，錯字、重複、不通順的地方一律先放著，等整篇的骨架出來以後再一起處理。結果不但寫得比較快，改出來的文章也比較有一致的語氣，因為它是在同一口氣裡寫完的，而不是一句一句拼起來的。


寫到這裡，我停下來喝了一口已經涼掉的咖啡。



## 關於斷行

寫詩或抄歌詞的時候，我會在同一段裡按一次 Enter 換行，
讓每一句單獨占一行，
但它們仍然屬於同一段。
要開始新的段落，就空一行。

這個規則和很多 Markdown 工具不一樣。嚴格來說，Markdown 會把同一段裡的換行合併成一個空格，但我寫中文的時候，從來不希望兩行字被接起來。對我來說，*what you see is what you wrote* 才是對的。

## 卡住的時候

當然也有寫不出來的早上。坐下來兩個小時，螢幕上只有一個標題和半句話。這種時候我會做三件事：第一，把正在寫的段落複製到一篇新的筆記，假裝那是別人寫的草稿，用讀者的眼光挑它的毛病；第二，起身去櫃台再點一杯水，順便看看窗外的路人；第三，如果還是不行，就乾脆改寫一封信給朋友，用聊天的語氣把想說的事說一遍。通常寫到第三件事的時候，真正想說的那句話就會自己冒出來。

後來我在 Anne Lamott 的書裡讀到 *shitty first drafts* 這個說法，才知道原來大家都一樣。她說每個作家的初稿都很糟，差別只在於有沒有讓它存在。這句話我抄在紙本筆記的第一頁，**卡住的時候就翻回去看**。

> 初稿只要存在就好，不必好。這是我抄在第一頁的版本，原文在 [Bird by Bird](https://example.com/bird-by-bird) 裡，寫得比我記得的長很多，也比較好笑，所以每次重讀都會發現上次漏掉的句子。
>
> > 朋友回我：**那第二稿呢？**
>
> 卡住時的三件事：
> - 換一篇新的筆記
> - 起身點一杯水
>   - 順便看窗外
> 1. 改寫成一封信
> - [ ] 下次卡住時試試看第四件事

> [!note] 提醒
> Callout 先照一般引用顯示，\`[!note]\` 是普通文字。

## 改稿的記號

重讀草稿的時候，我會把想留下的句子標成==螢光==，把決定刪掉的先劃成~~刪除線~~，不急著真的刪，隔一週再看一次。標記也可以疊在一起，例如 **==最重要的那一句==**，或是 ~~*一時興起的比喻*~~。每一輪改稿的狀態，記在一張小表格裡：

| 篇名 | 字數 | 狀態 |
|---|---:|---|
| 在咖啡店寫字的一年 | 2400 | ==改第二輪== |
| 紙本筆記的用法 | 900 | ~~放棄~~ |

改完一輪，就在筆記最後加一條分隔線，下面寫給下一輪的自己。
---

***

## 還想試的事

明年想試著每個月寫一篇比較長的文章，大約三、四千字，題目先不設限。另外也想把這一年的筆記重新讀一遍，挑出幾篇改寫成可以給別人看的版本。數學課的時候老師說過 2*3*4 的答案是二十四，那種簡單直接的感覺，也是我希望自己的文章能有的樣子。

想讀的書先記在這裡：[Bird by Bird](https://example.com/bird-by-bird "Anne Lamott") 和 [**《寫作這回事》**](https://example.com/on-writing)。咖啡店的菜單放在 https://example.com/menu，偶爾會換季節限定的豆子。上次拍的豆子照片 ![[咖啡豆.jpg]] 還沒整理。

最後記一件小事：咖啡店的老闆上個月換了新的豆子，酸味比較明亮，**我還在習慣**。也許明年的這個時候，我會覺得以前的豆子太苦了也說不定。
`;

/** Where the sample note sits in the sample vault. */
export const SAMPLE_NOTE_PATH = "在咖啡店寫字的一年.md";

const MINUTE_MS = 60_000;

/** The sample vault's files, each with how many days, then minutes, before it is opened it was last modified. */
const SAMPLE_FILES: readonly (readonly [
  path: string,
  content: FileContent,
  days: number,
  minutes: number,
])[] = [
  [SAMPLE_NOTE_PATH, SAMPLE_NOTE, 0, 10],
  ["日記/2026-12-9.md", "# 2026-12-9\n\n週二，下雨。\n", 2, 0],
  ["日記/2026-12-10.md", "# 2026-12-10\n\n今天把側欄做出來了。\n", 1, 0],
  ["日記/2026-12-11.md", "# 2026-12-11\n", 0, 0],
  ["專案/Kushi/設計.md", "# 設計\n\n一切從筆記出發。\n", 4, 0],
  ["專案/Kushi/白板.canvas", "{}", 4, 0],
  ["專案/讀書會/第 2 次.md", "# 第 2 次\n", 200, 0],
  ["專案/讀書會/第 10 次.md", "# 第 10 次\n", 10, 0],
  ["附件/咖啡豆.jpg", COFFEE_BEANS_JPG, 1, 0],
  ["附件/咖啡杯.png", COFFEE_CUP_PNG, 1, 0],
  ["附件/蒸氣.gif", STEAM_GIF, 1, 0],
  ["一個名字很長很長很長很長很長很長的筆記，長到側欄放不下.md", "# 長名字\n", 6, 0],
  ["README.md", "# 我的筆記\n", 800, 0],
  [".obsidian/app.json", "{}", 1, 0],
];

/**
 * A small vault to open the app on without a real folder: the sample note,
 * nested folders, files that are not notes (real images among them, one the
 * sample note embeds), a hidden `.obsidian`, an empty folder, numbered names
 * that sort by value, a long name, and notes last modified from just now to
 * years ago. What is written once it is open gets the time `now` gives, in
 * milliseconds.
 */
export const createSampleVault = (now: () => number = Date.now): MemoryVault => {
  const opened = new Date(now());
  let seeding: number | undefined;
  const vault = createMemoryVault(
    { name: "我的筆記", files: {}, folders: ["收件匣"] },
    () => seeding ?? now(),
  );
  for (const [path, content, days, minutes] of SAMPLE_FILES) {
    const at = new Date(opened);
    at.setDate(at.getDate() - days);
    seeding = at.getTime() - minutes * MINUTE_MS;
    vault.writeOutside(path, content);
  }
  seeding = undefined;
  return vault;
};

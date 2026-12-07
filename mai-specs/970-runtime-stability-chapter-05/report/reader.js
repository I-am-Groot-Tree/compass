(() => {
  const dialog = document.querySelector("dialog");
  const input = dialog.querySelector("input");
  const hits = dialog.querySelector("[data-hits]");
  const targets = [...document.querySelectorAll(".document h2[id],.asset[id]")];
  function update() {
    const phrase = input.value.trim().toLowerCase();
    hits.replaceChildren();
    for (const target of targets) {
      const title = target.matches("details")
        ? target.querySelector("summary").textContent
        : target.textContent;
      let content = target.textContent;
      if (target.matches("h2")) {
        for (
          let next = target.nextElementSibling;
          next && !next.matches("h2");
          next = next.nextElementSibling
        )
          content += " " + next.textContent;
      }
      if (phrase && !content.toLowerCase().includes(phrase)) continue;
      const link = document.createElement("a");
      link.href = "#" + target.id;
      link.textContent = title;
      hits.append(link);
    }
    if (!hits.children.length) hits.textContent = "没有匹配章节。";
  }
  function search() {
    update();
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
  }
  function reveal() {
    const node = document.getElementById(location.hash.slice(1));
    if (!node) return;
    const details = node.closest("details");
    if (details) details.open = true;
    node.scrollIntoView({ block: "start" });
  }
  document
    .querySelectorAll("[data-search]")
    .forEach((button) => button.addEventListener("click", search));
  input.addEventListener("input", update);
  hits.addEventListener("click", (event) => {
    if (event.target.closest("a")) {
      dialog.close();
      setTimeout(reveal, 0);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && dialog.open) {
      event.preventDefault();
      dialog.close();
      return;
    }
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !dialog.open) {
      event.preventDefault();
      search();
    }
  });
  window.addEventListener("hashchange", reveal);
  if (location.hash) reveal();
  for (const pre of document.querySelectorAll(".document pre")) {
    const bar = document.createElement("div"),
      button = document.createElement("button");
    bar.className = "code-tools";
    button.textContent = "复制代码";
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        button.textContent = "已复制";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(pre);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        button.textContent = "已选中，可复制";
      }
    });
    bar.append(button);
    pre.before(bar);
  }
})();

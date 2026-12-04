// 시험용 준비: 시작 화면 닫기, 모든 도구 카드·메뉴 항목을 보이게
module.exports = async (p) => {
  await p.evaluate(() => { try { localStorage.setItem('sm.tour', '1'); } catch (e) {} });
  await p.waitForTimeout(1500);
  await p.evaluate(() => {
    document.querySelector('#tourSkip') && !document.querySelector('#tourDlg').hidden && document.querySelector('#tourSkip').click();
    const st = document.querySelector('#startScreen');
    if (st && !st.hidden) document.querySelector('#startBack')?.click() || (document.body.classList.remove('at-start'), st.hidden = true);
    document.querySelectorAll('details').forEach((d) => { d.open = true; });
    const style = document.createElement('style');
    style.textContent = '.side .card{display:flex!important}.side-tabs{display:none!important}';
    document.head.appendChild(style);
  });
  await p.waitForTimeout(800);
};

// 툴바 아이콘을 누르면 사이드 패널이 열린다. (서비스 워커가 시작될 때마다 설정)
if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(e => console.error(e));
}

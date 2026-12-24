// ============================================================
// 导出页: 日期范围 + 格式, 调用主进程保存
// ============================================================

const ExportPage = (() => {
  const $start   = document.getElementById('export-start');
  const $end     = document.getElementById('export-end');
  const $format  = document.getElementById('export-format');
  const $run     = document.getElementById('export-run');
  const $result  = document.getElementById('export-result');

  function showResult(state, html) {
    $result.className = 'export-result ' + state;
    $result.innerHTML = html;
    $result.classList.remove('hidden');
  }

  async function run() {
    const startDate = $start.value;
    const endDate   = $end.value;
    const format    = $format.value;
    if (!startDate || !endDate) {
      showResult('error', '请选择开始和结束日期。');
      return;
    }
    if (startDate > endDate) {
      showResult('error', '开始日期不能晚于结束日期。');
      return;
    }
    $run.disabled = true;
    $run.textContent = '导出中…';
    showResult('', '正在生成文件…');
    try {
      const res = await window.api.exportRun({ format, startDate, endDate });
      if (res.ok) {
        showResult('ok',
          `✅ 已导出: <strong>${format.toUpperCase()}</strong> · 共 ${startDate} ~ ${endDate}
           <a href="#" id="reveal-file" data-path="${res.path}">在文件夹中显示</a>`);
        document.getElementById('reveal-file').addEventListener('click', (e) => {
          e.preventDefault();
          window.api.revealFile(e.currentTarget.dataset.path);
        });
      } else {
        showResult('error', '导出失败: ' + (res.message || '未知错误'));
      }
    } catch (err) {
      console.error(err);
      showResult('error', '导出异常: ' + err.message);
    } finally {
      $run.disabled = false;
      $run.textContent = '导出';
    }
  }

  async function init() {
    // 默认日期: 本月第一天 ~ 今天
    const today = await window.api.todayKey();
    const firstDay = today.slice(0, 8) + '01';
    $start.value = firstDay;
    $end.value   = today;
    $run.addEventListener('click', run);
  }

  return { init };
})();

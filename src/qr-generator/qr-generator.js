const $ = (id) => document.getElementById(id);

$('qrForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = $('url').value.trim();
    $('qrError').textContent = '';
    $('qrResult').hidden = true;
    if (!text) { $('qrError').textContent = 'Type or paste a link or some text first.'; $('url').focus(); return; }
    if (typeof QRCode === 'undefined') { $('qrError').textContent = 'This page needs the internet to make QR codes. Connect, then reload it.'; return; }

    $('qrcode').innerHTML = '';
    try {
        new QRCode($('qrcode'), { text, width: 256, height: 256, colorDark: '#000000', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
    } catch {
        $('qrError').textContent = 'That text is too long for one QR code. Shorten it, or use Send a file instead.';
        return;
    }
    $('qrResult').hidden = false;
    $('url').blur(); // puts the phone's keyboard away
    $('qrResult').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});

$('saveQR').addEventListener('click', () => {
    const canvas = $('qrcode').querySelector('canvas'), link = document.createElement('a');
    link.download = 'vision-wire-qr.png';
    link.href = canvas ? canvas.toDataURL('image/png') : $('qrcode').querySelector('img').src;
    link.click();
});

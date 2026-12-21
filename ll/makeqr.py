import sys
import qrcode

url, out = sys.argv[1], sys.argv[2]
qr = qrcode.QRCode(border=2, box_size=10)
qr.add_data(url)
qr.make(fit=True)
img = qr.make_image(fill_color="black", back_color="white")
img.save(out)

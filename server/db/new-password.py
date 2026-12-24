"""Creates the password of bibref_server_login. Shows no secret and saves nothing; uses the macOS clipboard."""
import base64, hashlib, hmac, secrets, subprocess, sys
def verifier(password, salt, rounds=4096):
    b = lambda x: base64.b64encode(x).decode()
    mac = lambda k, m: hmac.new(k, m, hashlib.sha256).digest()
    salted = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, rounds)
    return f"SCRAM-SHA-256${rounds}:{b(salt)}${b(hashlib.sha256(mac(salted, b'Client Key')).digest())}:{b(mac(salted, b'Server Key'))}"
def copy(text): subprocess.run(['/usr/bin/pbcopy'], input=text.encode(), check=True)
if __name__ == '__main__':
    if not sys.stdin.isatty(): sys.exit('Run this in a normal Terminal window.')
    password = secrets.token_hex(32)
    try:
        copy(password)
        input('1. The password is on the clipboard. Save it in your password manager, then press Enter. ')
        copy(f"alter role bibref_server_login password '{verifier(password, secrets.token_bytes(16))}';")
        input('2. The SQL command is on the clipboard. Paste and run it in the Supabase SQL editor, then press Enter. ')
    finally:
        copy('')
    print('Done. The clipboard is empty.')

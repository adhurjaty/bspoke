# S3 spike: custodial sign-in bridge

Throwaway code for M0 spike S3 (see `docs/M0.md`). Simulates the backend
bridge for Apple/Google users and the app calls that follow:

```sh
go build -o s3 .
PDS_ADMIN_PASSWORD="$(ssh hetzner 'docker exec pds-dmdvrzgd8z1dgvxeb6ar6j3n printenv PDS_ADMIN_PASSWORD')" \
  ./s3 -sub <stand-in provider subject>
```

The custodial password is derived as HMAC-SHA256(bridge secret,
"password:apple:"+subject); the bridge secret is `~/.config/bspoke/bridge-secret`.
Real Apple/Google ID-token verification is T9.

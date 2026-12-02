#!/bin/sh
# Records progeo/tests/fixtures/geobase/geobase_oracle.json: what the original
# GeobaseWEB PHP scripts do with the requests of cases.json.
#
#   progeo/tests/fixtures/geobase/oracle/record.sh /path/to/geoBase
#
# /path/to/geoBase is the copy of the old server's GeobaseWEB folder
# (Afvalzorg/, krefeld/, stabi/). The scripts run unchanged under PHP's
# built-in server in a container (docroot = the old hosting path, so the
# absolute paths in exec_*.php resolve); only these are replaced:
# - PHPMailer by a stub that records the mails (PHPMailerAutoload.php),
# - mail()'s sendmail by a script that appends the message to a log,
# - status.progeo.com (krefeld's forward) points to 127.0.0.1, which refuses,
# - the address lists email_*.txt hold invented addresses.
# Nothing of the scripts (they contain passwords) ends up in the fixture.
set -eu

SRC=$(cd "${1:?path to the geoBase folder}" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$(cd "$HERE/.." && pwd)

MSYS_NO_PATHCONV=1 docker run --rm \
  --add-host status.progeo.com:127.0.0.1 \
  -v "$SRC:/src:ro" -v "$HERE:/harness:ro" -v "$OUT:/out" \
  php:8.3-cli-alpine sh -euc '
ROOT=/mnt/rid/97/91/51359791/htdocs/Data/progeo
WEB=$ROOT/GeobaseWEB
mkdir -p /oracle $WEB/Afvalzorg/files/smartex $WEB/Afvalzorg/upload $WEB/krefeld/files $WEB/stabi/files $WEB/stabi/upload
mkdir -p /mnt/rid/97/91/51359791/htdocs/Data/DB/PHPMailer
cp /harness/PHPMailerAutoload.php /mnt/rid/97/91/51359791/htdocs/Data/DB/PHPMailer/

cp /src/Afvalzorg/catch.php /src/Afvalzorg/wdog.php $WEB/Afvalzorg/
for st in hol sch nau; do
  cp /src/Afvalzorg/files/live_$st.php /src/Afvalzorg/files/ack_$st.php /src/Afvalzorg/files/exec_$st.php $WEB/Afvalzorg/files/
done
cp /src/krefeld/catch.php $WEB/krefeld/
cp /src/stabi/catch.php /src/stabi/reply.php /src/stabi/wdog.php $WEB/stabi/
# Real addresses and names hard-coded in the scripts are swapped for invented
# ones (the fixture is committed); nothing else of the scripts is touched.
find $WEB -name "*.php" -exec sed -i \
  -e "s/[A-Za-z0-9._-]*@sbb\.spk-berlin\.de/pforte-test@progeo.com/g" \
  -e "s/wolfffff@progeo\.com/leckmelder@progeo.com/g" \
  -e "s/utf8_decode(\"AltMan\")/utf8_decode(\"Team\")/g" {} +

printf "geologger-hol@progeo.com" > $WEB/Afvalzorg/email_hol_mod.txt
printf "geologger-sch@progeo.com" > $WEB/Afvalzorg/email_sch_mod.txt
printf "deponie-nau@progeo.com;labor-nau@progeo.com" > $WEB/Afvalzorg/email_nau.txt

cd $ROOT
find . -type f | sed "s|^\./||" | php -r "echo json_encode(array_values(array_filter(array_map(\"trim\", file(\"php://stdin\")))));" > /oracle/scripts.json

printf "#!/bin/sh\n{ echo \"----- sendmail \$*\"; cat; } >> /oracle/sendmail.log\n" > /oracle/sendmail.sh
chmod +x /oracle/sendmail.sh
touch /oracle/mails.jsonl /oracle/sendmail.log /oracle/php_errors.log
chmod -R a+rwX /oracle $ROOT

php -d display_errors=0 -d log_errors=1 -d error_log=/oracle/php_errors.log \
    -d date.timezone=Europe/Berlin -d sendmail_path=/oracle/sendmail.sh \
    -d upload_max_filesize=64M -d post_max_size=64M \
    -S 127.0.0.1:8080 -t $ROOT >/dev/null 2>&1 &
sleep 1
php -d date.timezone=Europe/Berlin /harness/driver.php /harness/cases.json /out/geobase_oracle.json
'

#!/bin/sh
# run once as root on the server
apt-get install -y unzip
npm install -g n
for v in 20 22 23; do n download $v; done

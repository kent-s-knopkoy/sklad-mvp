#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${PLANTUML_JAR:?Укажите путь к plantuml.jar}"
mkdir -p figures
java -Djava.awt.headless=true -jar "$PLANTUML_JAR" -charset UTF-8 -tsvg -o figures ./*.puml
dot -Tsvg 08-dfd.dot -o figures/08-dfd.svg

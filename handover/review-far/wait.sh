#!/bin/zsh
# Waits until the sweep log prints its last line.
until grep -q '^done$' $1; do perl -e 'select(undef,undef,undef,15)'; done
